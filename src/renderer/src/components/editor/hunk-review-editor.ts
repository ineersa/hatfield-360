// The editor's side of hunk review: Show in hunk, Add Review Note, and the notes hunk's sessions
// hold on the shown file, as gutter icons with the thread on hover.
import {
  MenuId,
  MenuRegistry
} from '@codingame/monaco-vscode-api/vscode/vs/platform/actions/common/actions'
import { mainErrorMessage } from '@/lib/main-error-message'
import { runningHunkTabs, useHunkTabStore } from '@/state/hunk-tab-store'
import { notify } from '@/state/notification-store'
import { useReviewNoteStore } from '@/state/review-note-store'
import { useShellLayoutStore } from '@/state/shell-layout-store'
import type { HunkEditorNote } from '../../../../shared/source-control-api'
import { monaco } from './monaco-environment'

const SHOW_IN_HUNK = 'hatfield.editor.showInHunk'
const ADD_REVIEW_NOTE = 'hatfield.editor.addReviewNote'

/** The editor the commands act on, and the file it shows. */
let target: { editor: monaco.editor.ICodeEditor; path: () => string | null } | null = null
let notes: monaco.editor.IEditorDecorationsCollection | null = null

async function showInHunk(): Promise<void> {
  const path = target?.path() ?? null
  const line = target?.editor.getPosition()?.lineNumber
  if (path === null || line === undefined) return
  const tabs = runningHunkTabs()
  try {
    const shown =
      tabs.length === 0
        ? { status: 'none' as const, reason: 'No hunk tab is open: start Review in the Git view.' }
        : await window.desktop.showInHunk(
            path,
            line,
            tabs.map((tab) => tab.terminalId)
          )
    if (shown.status === 'none') {
      notify({ severity: 'info', title: 'Show in hunk', body: shown.reason })
      return
    }
    const tab = tabs.find((each) => each.terminalId === shown.terminalId)
    if (tab) useHunkTabStore.getState().activateTab(tab.tabId)
    useShellLayoutStore.getState().showGit()
  } catch (error) {
    notify({ severity: 'error', title: 'Show in hunk', body: mainErrorMessage(error) })
  }
}

function addReviewNote(): void {
  const path = target?.path() ?? null
  const selection = target?.editor.getSelection()
  if (path === null || !selection) return
  // A selection ending at a line's start doesn't take that line in.
  const to =
    selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
      ? selection.endLineNumber - 1
      : selection.endLineNumber
  useReviewNoteStore.getState().start(path, { from: selection.startLineNumber, to })
}

monaco.editor.registerCommand(SHOW_IN_HUNK, () => void showInHunk())
monaco.editor.registerCommand(ADD_REVIEW_NOTE, addReviewNote)
MenuRegistry.appendMenuItem(MenuId.EditorContext, {
  command: { id: SHOW_IN_HUNK, title: 'Show in hunk' },
  group: '1_hunk',
  order: 1
})
MenuRegistry.appendMenuItem(MenuId.EditorContext, {
  command: { id: ADD_REVIEW_NOTE, title: 'Add Review Note…' },
  group: '1_hunk',
  order: 2
})

/** A thread as the hover shows it: who wrote each note, then what. */
const hoverOf = (note: HunkEditorNote): monaco.IMarkdownString[] =>
  note.notes.map((entry) => ({
    value: `**${entry.author ?? (entry.by === 'user' ? 'You' : 'Agent')}**\n\n${entry.text}`
  }))

/** Shows the notes hunk's sessions hold on the shown file; none when no hunk tab has any. */
export async function refreshHunkNotes(): Promise<void> {
  const current = target
  const path = current?.path() ?? null
  if (!current || path === null) return
  const tabs = runningHunkTabs()
  const found =
    tabs.length === 0
      ? []
      : await window.desktop
          .hunkNotesInFile(
            path,
            tabs.map((tab) => tab.terminalId)
          )
          .catch(() => [])
  // Another file may be shown by now.
  if (target !== current || current.path() !== path) return
  const model = current.editor.getModel()
  const lines = model?.getLineCount() ?? 0
  const shown = found.filter((note) => note.line <= lines)
  current.editor.updateOptions({ glyphMargin: shown.length > 0 })
  notes?.set(
    shown.map((note) => ({
      range: new monaco.Range(note.line, 1, note.line, 1),
      options: {
        glyphMarginClassName: 'codicon codicon-comment-discussion hunk-note-glyph',
        glyphMarginHoverMessage: hoverOf(note),
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
      }
    }))
  )
}

const refreshOnFocus = (): void => void refreshHunkNotes()

/** Makes `editor` the one the commands act on, with its notes kept up to date. */
export function attachHunkReview(
  editor: monaco.editor.ICodeEditor,
  path: () => string | null
): () => void {
  target = { editor, path }
  notes = editor.createDecorationsCollection()
  // The new file's notes load once it is shown (refreshHunkNotes).
  const changed = editor.onDidChangeModel(() => notes?.clear())
  window.addEventListener('focus', refreshOnFocus)
  const unsubscribeTabs = useHunkTabStore.subscribe((state, previous) => {
    if (state.tabs !== previous.tabs) void refreshHunkNotes()
  })
  const unsubscribeNotes = useReviewNoteStore.subscribe((state, previous) => {
    if (state.added !== previous.added) void refreshHunkNotes()
  })
  return () => {
    changed.dispose()
    window.removeEventListener('focus', refreshOnFocus)
    unsubscribeTabs()
    unsubscribeNotes()
    if (target?.editor === editor) target = null
  }
}
