import type { editor } from 'monaco-editor'
import { isPlainObject } from '../../../shared/plain-object'
import { useEditorTabStore } from './editor-tab-store'

/**
 * Each open tab's cursor, scroll position and folds, as the editor saved them: kept while another tab
 * is shown and across restarts. Here rather than with the editor, so saving them needs no Monaco.
 */
const viewStates = new Map<string, editor.ICodeEditorViewState>()
const listeners = new Set<() => void>()

/** Whether stored data has the shape of a view state the editor saved. */
export function isEditorViewState(value: unknown): value is editor.ICodeEditorViewState {
  return isPlainObject(value) && Array.isArray(value.cursorState) && isPlainObject(value.viewState)
}

export const editorViewState = (path: string): editor.ICodeEditorViewState | undefined =>
  viewStates.get(path)

export function setEditorViewState(path: string, state: editor.ICodeEditorViewState): void {
  viewStates.set(path, state)
  for (const listener of listeners) listener()
}

export function subscribeEditorViewStates(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** How far each Markdown tab's preview is scrolled, kept while it shows only the source or another tab. */
const previewScrolls = new Map<string, number>()

export const markdownPreviewScroll = (path: string): number | undefined => previewScrolls.get(path)

export function setMarkdownPreviewScroll(path: string, top: number): void {
  previewScrolls.set(path, top)
}

// A view state lives as long as its tab, or until Reopen Closed Tab can no longer bring it back.
useEditorTabStore.subscribe((state) => {
  const kept = (path: string): boolean =>
    [...state.tabs, ...state.recentlyClosed].some((tab) => tab.path === path)
  for (const path of viewStates.keys()) if (!kept(path)) viewStates.delete(path)
  for (const path of previewScrolls.keys()) if (!kept(path)) previewScrolls.delete(path)
})
