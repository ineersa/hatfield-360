// Who last changed the caret's line, at its end, as VS Code's Git extension shows it: Monaco has no
// blame of its own, so main runs `git blame` on the editor's text and this draws the answer.
import {
  MenuId,
  MenuRegistry
} from '@codingame/monaco-vscode-api/vscode/vs/platform/actions/common/actions'
import { ageText } from '@/lib/elapsed-time'
import { useSettingsStore } from '@/state/settings-store'
import { useSourceControlStore } from '@/state/source-control-store'
import type { BlameCommit, EditorBlame } from '../../../../shared/editor-api'
import type { SourceControlGroup } from '../../../../shared/source-control-api'
import { monaco } from './monaco-environment'

const TOGGLE = 'hatfield.git.toggleBlame'
/** As long as VS Code's blame note lets a summary run. */
const SUMMARY_LENGTH = 50

let enabled = false
let target: { editor: monaco.editor.ICodeEditor; path: () => string | null } | null = null
let note: monaco.editor.IEditorDecorationsCollection | null = null
/** The caret's line when the note was last placed; typing on it hides the note until the caret leaves. */
let notedLine: number | null = null
/** Bumped when HEAD may have moved (a commit, a branch switch), so cached blame is read again. */
let generation = 0
let cached: {
  model: monaco.editor.ITextModel
  version: number
  generation: number
  blame: Promise<EditorBlame>
} | null = null

monaco.editor.registerCommand(TOGGLE, () => {
  const { values, update } = useSettingsStore.getState()
  void update('editor.gitBlame', !values['editor.gitBlame'])
})
MenuRegistry.appendMenuItem(MenuId.CommandPalette, {
  command: { id: TOGGLE, title: 'Toggle Git Blame' }
})

/** The editor's text of `path` blamed, read once per edit of it. */
function blameOf(path: string, model: monaco.editor.ITextModel): Promise<EditorBlame> {
  const version = model.getVersionId()
  if (cached?.model === model && cached.version === version && cached.generation === generation) {
    return cached.blame
  }
  const blame = window.desktop
    .blameText(path, model.getValue())
    .catch((): EditorBlame => ({ status: 'none' }))
  cached = { model, version, generation, blame }
  return blame
}

const truncated = (text: string): string =>
  text.length > SUMMARY_LENGTH ? `${text.slice(0, SUMMARY_LENGTH)}…` : text

/** Text a hover shows as written: Markdown's characters escaped, indents and line breaks kept. */
const literal = (text: string): string =>
  text
    .replaceAll(/[\\`*_{}[\]()#+\-.!|<>~=&]/g, '\\$&')
    .replaceAll(/^[ \t]+/gm, (indent) => '&nbsp;'.repeat(indent.length))
    .replaceAll('\n', '  \n')

function noteOf(commit: BlameCommit | null): {
  text: string
  card: monaco.IMarkdownString
} {
  if (!commit) {
    return {
      text: 'You (Uncommitted changes)',
      card: { value: '**You**\n\nUncommitted changes' }
    }
  }
  const date = new Date(commit.authorTime)
  return {
    text: `${truncated(commit.summary)}, ${commit.author} (${ageText(commit.authorTime)})`,
    card: {
      value: [
        `**${literal(commit.author)}**, ${literal(date.toLocaleString())} (${ageText(commit.authorTime)})`,
        literal(commit.message),
        `\`${commit.hash.slice(0, 8)}\``
      ].join('\n\n')
    }
  }
}

/** Places the note on the caret's line, or clears it: blame off, no file, or nothing git knows. */
async function showBlame(): Promise<void> {
  const current = target
  const path = current?.path() ?? null
  const model = current?.editor.getModel()
  const line = current?.editor.getPosition()?.lineNumber
  notedLine = line ?? null
  if (!enabled || !current || path === null || !model || line === undefined) {
    note?.clear()
    return
  }
  const version = model.getVersionId()
  const asked = generation
  const blame = await blameOf(path, model)
  // Moved on while git ran: another file, an edit, a commit, the caret elsewhere, or blame off.
  if (
    !enabled ||
    generation !== asked ||
    target !== current ||
    current.editor.getModel() !== model ||
    model.getVersionId() !== version ||
    current.editor.getPosition()?.lineNumber !== line
  ) {
    return
  }
  const hash = blame.status === 'blame' ? blame.lines[line - 1] : undefined
  if (blame.status !== 'blame' || hash === undefined) {
    note?.clear()
    return
  }
  const { text, card } = noteOf(hash === null ? null : (blame.commits[hash] ?? null))
  const end = model.getLineMaxColumn(line)
  note?.set([
    {
      range: new monaco.Range(line, end, line, end),
      options: {
        after: { content: text, inlineClassName: 'git-blame-note' },
        hoverMessage: card,
        showIfCollapsed: true
      }
    }
  ])
}

/** Turns the note on or off, as the setting says. */
export function setGitBlame(on: boolean): void {
  if (on === enabled) return
  enabled = on
  void showBlame()
}

/** Shows the note for the file the editor now shows. */
export const refreshGitBlame = (): Promise<void> => showBlame()

function readAgain(): void {
  generation += 1
  void showBlame()
}

/** What a commit, checkout or rebase changes in the Git view; a status read alone doesn't. */
const headState = (groups: readonly SourceControlGroup[] | null): string =>
  JSON.stringify(
    groups?.map((group) =>
      group.status === 'git'
        ? [group.root, group.branch, group.ahead, group.behind, group.operation, group.files]
        : [group.root, group.status]
    ) ?? null
  )

/** Makes `editor` the one whose caret's line shows its blame. */
export function attachGitBlame(
  editor: monaco.editor.ICodeEditor,
  path: () => string | null
): () => void {
  target = { editor, path }
  note = editor.createDecorationsCollection()
  const swapped = editor.onDidChangeModel(() => note?.clear())
  // Typing on the caret's line hides its note until the caret leaves; other edits place it again.
  const edited = editor.onDidChangeModelContent((event) => {
    const line = editor.getPosition()?.lineNumber
    const onLine = event.changes.some(
      ({ range }) =>
        line !== undefined && range.startLineNumber <= line && line <= range.endLineNumber
    )
    if (onLine || line === undefined) note?.clear()
    else void showBlame()
  })
  const moved = editor.onDidChangeCursorPosition((event) => {
    if (event.position.lineNumber !== notedLine) void showBlame()
  })
  window.addEventListener('focus', readAgain)
  const unsubscribe = useSourceControlStore.subscribe((state, previous) => {
    if (
      state.groups !== previous.groups &&
      headState(state.groups) !== headState(previous.groups)
    ) {
      readAgain()
    }
  })
  return () => {
    swapped.dispose()
    edited.dispose()
    moved.dispose()
    window.removeEventListener('focus', readAgain)
    unsubscribe()
    if (target?.editor === editor) {
      target = null
      cached = null
    }
  }
}
