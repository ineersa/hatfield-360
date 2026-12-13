import { create } from 'zustand'
import type { MarkdownMode } from '../../../shared/files-session-api'

type EditorTabLoad =
  | { status: 'loading' }
  /** `large` shows the file's start, read-only; `binary` shows nothing. */
  /** `outside`: a file outside the workspace, read-only. */
  | { status: 'ready'; file: 'text' | 'large' | 'binary'; size: number; outside?: true }
  | { status: 'error'; message: string }

/**
 * The file on disk differs from the tab's text and the tab has unsaved edits: `disk` when that was
 * seen on disk, `save` when a save found it. The user picks which version stays.
 */
type EditorTabConflict = 'disk' | 'save'

export type EditorTab = {
  path: string
  load: EditorTabLoad
  /** Edited since it was opened or last saved. */
  dirty: boolean
  /** Deleted or renamed away on disk; saving creates it again. */
  deleted: boolean
  conflict: EditorTabConflict | null
  /** How a Markdown tab shows its file; other tabs keep `source`. */
  markdownMode: MarkdownMode
}

const newTab = (path: string): EditorTab => ({
  path,
  load: { status: 'loading' },
  dirty: false,
  deleted: false,
  conflict: null,
  markdownMode: 'source'
})

/** Toggle Markdown Preview's order: Source, Split, Preview, then Source again. */
export const nextMarkdownMode = (mode: MarkdownMode): MarkdownMode =>
  mode === 'source' ? 'split' : mode === 'split' ? 'preview' : 'source'

/** Where in a file to show once its tab does: a range on one line, columns from 0. */
type EditorPosition = {
  /** Null keeps the cursor the file already has, only showing it. */
  line: number | null
  start: number
  end: number
  /** The editor takes the keys, as when a result is opened with Enter. */
  focus: boolean
}

/** A tab Reopen Closed Tab can bring back. */
type ClosedTab = { path: string; markdownMode: MarkdownMode }

/** How many closed tabs Reopen Closed Tab remembers, and how many files Recent Files lists. */
const CLOSED_TABS_LIMIT = 20
const RECENT_FILES_LIMIT = 30

type EditorTabState = {
  /** In tab-bar order. */
  tabs: EditorTab[]
  activePath: string | null
  /** This workspace's closed tabs, the latest first. */
  recentlyClosed: ClosedTab[]
  /** This workspace's files as they were last opened or shown in a tab, the latest first. */
  recentFiles: string[]
  /** Where the editor should go next, set by opening a file at a position. */
  reveal: (EditorPosition & { path: string }) | null
  /** Opens a tab for the file, or switches to it if it is already open; `at` selects a range in it. */
  open: (path: string, at?: EditorPosition) => void
  /** The editor showed `reveal`. */
  revealDone: () => void
  activate: (path: string) => void
  /** Moves a tab to another tab's place in the bar. */
  move: (path: string, before: string) => void
  /** The tab's file was moved to `to`: the tab shows it there, in its place (closed if `to` has one). */
  retarget: (from: string, to: string) => void
  /** Closes the tab, dropping unsaved changes; the neighbour to its right becomes active. */
  close: (path: string) => void
  /** Takes `closed` off the closed tabs; `reopen` opens it again, as it was, with the keys. */
  takeClosed: (closed: ClosedTab, reopen: boolean) => void
  setLoad: (path: string, load: EditorTabLoad) => void
  setDirty: (path: string, dirty: boolean) => void
  setDeleted: (path: string, deleted: boolean) => void
  setConflict: (path: string, conflict: EditorTabConflict | null) => void
  setMarkdownMode: (path: string, markdownMode: MarkdownMode) => void
  /**
   * Puts back a workspace's saved tabs in place of the open ones, with its closed tabs and recent
   * files; tabs with unsaved changes stay.
   */
  restore: (
    saved: { path: string; markdownMode: MarkdownMode }[],
    activePath: string | null,
    history: { recentlyClosed: ClosedTab[]; recentFiles: string[] }
  ) => void
}

/** `path` first in the recent files. */
const touched = (recentFiles: string[], path: string): string[] =>
  [path, ...recentFiles.filter((other) => other !== path)].slice(0, RECENT_FILES_LIMIT)

const update = (tabs: EditorTab[], path: string, change: Partial<EditorTab>): EditorTab[] =>
  tabs.map((tab) => (tab.path === path ? { ...tab, ...change } : tab))

export const useEditorTabStore = create<EditorTabState>((set) => ({
  tabs: [],
  activePath: null,
  recentlyClosed: [],
  recentFiles: [],
  reveal: null,
  open: (path, at) =>
    set((state) => ({
      tabs: state.tabs.some((tab) => tab.path === path)
        ? state.tabs
        : [...state.tabs, newTab(path)],
      activePath: path,
      // Open again, it is no longer a closed tab to bring back.
      recentlyClosed: state.recentlyClosed.filter((closed) => closed.path !== path),
      recentFiles: touched(state.recentFiles, path),
      reveal: at ? { ...at, path } : null
    })),
  revealDone: () => set({ reveal: null }),
  activate: (path) =>
    set((state) => ({ activePath: path, recentFiles: touched(state.recentFiles, path) })),
  move: (path, before) =>
    set((state) => {
      const from = state.tabs.findIndex((tab) => tab.path === path)
      const to = state.tabs.findIndex((tab) => tab.path === before)
      const moved = state.tabs[from]
      if (!moved || to === -1 || from === to) return state
      const tabs = state.tabs.filter((tab) => tab.path !== path)
      tabs.splice(to, 0, moved)
      return { tabs }
    }),
  retarget: (from, to) =>
    set((state) => {
      const moved = state.tabs.find((tab) => tab.path === from)
      if (!moved || from === to) return state
      const tabs = state.tabs.some((tab) => tab.path === to)
        ? state.tabs.filter((tab) => tab !== moved)
        : state.tabs.map((tab) =>
            tab === moved ? { ...newTab(to), markdownMode: moved.markdownMode } : tab
          )
      return {
        tabs,
        activePath: state.activePath === from ? to : state.activePath,
        // The file is recent under its new path, and open there.
        recentFiles: [...new Set(state.recentFiles.map((path) => (path === from ? to : path)))],
        recentlyClosed: state.recentlyClosed.filter((closed) => closed.path !== to)
      }
    }),
  close: (path) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.path === path)
      const closed = state.tabs[index]
      if (!closed) return state
      const tabs = state.tabs.filter((tab) => tab.path !== path)
      const activePath =
        state.activePath === path
          ? (tabs[Math.min(index, tabs.length - 1)]?.path ?? null)
          : state.activePath
      const recentlyClosed = [
        { path, markdownMode: closed.markdownMode },
        ...state.recentlyClosed.filter((other) => other.path !== path)
      ].slice(0, CLOSED_TABS_LIMIT)
      return {
        tabs,
        activePath,
        recentlyClosed,
        recentFiles:
          activePath === null ? state.recentFiles : touched(state.recentFiles, activePath)
      }
    }),
  takeClosed: (closed, reopen) =>
    set((state) => {
      if (!state.recentlyClosed.includes(closed)) return state
      const recentlyClosed = state.recentlyClosed.filter((other) => other !== closed)
      if (!reopen) return { recentlyClosed }
      const { path } = closed
      const tab = state.tabs.find((other) => other.path === path)
      return {
        recentlyClosed,
        tabs: tab
          ? update(state.tabs, path, { markdownMode: closed.markdownMode })
          : [...state.tabs, { ...newTab(path), markdownMode: closed.markdownMode }],
        activePath: path,
        recentFiles: touched(state.recentFiles, path),
        // A Markdown preview has no editor to take the keys.
        reveal:
          closed.markdownMode === 'preview'
            ? null
            : { path, line: null, start: 0, end: 0, focus: true }
      }
    }),
  setLoad: (path, load) => set((state) => ({ tabs: update(state.tabs, path, { load }) })),
  setDirty: (path, dirty) => set((state) => ({ tabs: update(state.tabs, path, { dirty }) })),
  setDeleted: (path, deleted) => set((state) => ({ tabs: update(state.tabs, path, { deleted }) })),
  setConflict: (path, conflict) =>
    set((state) => ({ tabs: update(state.tabs, path, { conflict }) })),
  setMarkdownMode: (path, markdownMode) =>
    set((state) => ({ tabs: update(state.tabs, path, { markdownMode }) })),
  restore: (saved, activePath, { recentlyClosed, recentFiles }) =>
    set((state) => {
      const paths = saved.map((tab) => tab.path)
      const restored = [...new Set(paths)].map((path): EditorTab => {
        const open = state.tabs.find((tab) => tab.path === path)
        if (open) return open
        const markdownMode = saved.find((tab) => tab.path === path)?.markdownMode ?? 'source'
        return { ...newTab(path), markdownMode }
      })
      const unsaved = state.tabs.filter((tab) => tab.dirty && !paths.includes(tab.path))
      const tabs = [...restored, ...unsaved]
      const open = (path: string | null): boolean => tabs.some((tab) => tab.path === path)
      const active = [activePath, state.activePath].find(open) ?? tabs[0]?.path ?? null
      return {
        tabs,
        activePath: active,
        recentlyClosed: recentlyClosed.slice(0, CLOSED_TABS_LIMIT),
        recentFiles: recentFiles.slice(0, RECENT_FILES_LIMIT)
      }
    })
}))
