// VS Code's own quick diff (gutter markers, the peek with the previous version, Revert) on the text
// git has for each open file, as its Git extension provides it in VS Code.
import { Codicon } from '@codingame/monaco-vscode-api/vscode/vs/base/common/codicons'
import { ContextKeyExpr } from '@codingame/monaco-vscode-api/vscode/vs/platform/contextkey/common/contextkey'
import {
  MenuId,
  MenuRegistry
} from '@codingame/monaco-vscode-api/vscode/vs/platform/actions/common/actions'
import { registerExtension } from '@codingame/monaco-vscode-api/extensions'
import { updateUserConfiguration } from '@codingame/monaco-vscode-configuration-service-override'
import { ExtensionHostKind } from '@codingame/monaco-vscode-extensions-service-override'
import type { Uri } from 'vscode'
import { useSourceControlStore } from '@/state/source-control-store'
import type { ChangeMarkerBase } from '../../../../shared/editor-api'
import { isPlainObject } from '../../../../shared/plain-object'
import { revertEdit, type LineChange } from './change-revert'
import { monaco } from './monaco-environment'

// Its own extension: a second set of markers is a proposed API, which only an extension that asks gets.
const api = await registerExtension(
  {
    name: 'change-markers',
    publisher: 'hatfield',
    version: '1.0.0',
    engines: { vscode: '*' },
    enabledApiProposals: ['quickDiffProvider']
  },
  ExtensionHostKind.LocalProcess,
  { system: true }
).getApi()

/** Each set of markers: its text scheme, and each open file's base text by path. */
const SETS: Record<ChangeMarkerBase, { scheme: string; bases: Map<string, string> }> = {
  head: { scheme: 'hatfield-base', bases: new Map() },
  'pull-request': { scheme: 'hatfield-pull-request-base', bases: new Map() }
}
const changed = new api.EventEmitter<Uri>()

for (const { scheme, bases } of Object.values(SETS)) {
  api.workspace.registerTextDocumentContentProvider(scheme, {
    onDidChange: changed.event,
    provideTextDocumentContent: (uri) => bases.get(uri.path) ?? ''
  })
}
api.workspace.onDidCloseTextDocument((document) => {
  for (const { scheme, bases } of Object.values(SETS)) {
    if (document.uri.scheme === scheme) bases.delete(document.uri.path)
  }
})

const provider = (base: ChangeMarkerBase, label: string) => ({
  label,
  async provideOriginalResource(uri: Uri) {
    if (uri.scheme !== 'file') return undefined
    const text = await window.desktop.readBaseText(uri.fsPath, base)
    if (text.status === 'none') return undefined
    SETS[base].bases.set(uri.path, text.text)
    return uri.with({ scheme: SETS[base].scheme })
  }
})

// Uncommitted changes in the scheme's colours; the pull request's other changes, dimmer, beside them.
const sourceControl = api.scm.createSourceControl('hatfield', 'Git')
const headProvider = provider('head', 'Uncommitted Changes')
sourceControl.quickDiffProvider = headProvider
const pullRequestProvider = provider('pull-request', 'Pull Request')
sourceControl.secondaryQuickDiffProvider = pullRequestProvider

const LINE_FIELDS = [
  'originalStartLineNumber',
  'originalEndLineNumber',
  'modifiedStartLineNumber',
  'modifiedEndLineNumber'
] as const

const isLineChange = (value: unknown): value is LineChange =>
  isPlainObject(value) && LINE_FIELDS.every((field) => Number.isInteger(value[field]))

// VS Code's Git extension contributes Revert to the peek; this page has no menus extension point.
for (const [base, { scheme, bases }] of Object.entries(SETS)) {
  const command = `hatfield.revertChange.${base}`
  MenuRegistry.appendMenuItem(MenuId.SCMChangeContext, {
    command: { id: command, title: 'Revert Change', icon: Codicon.discard },
    group: 'navigation',
    when: ContextKeyExpr.equals('originalResourceScheme', scheme)
  })
  // The peek's actions get the file, its changes and which one the peek shows.
  monaco.editor.registerCommand(
    command,
    (_accessor, uri: unknown, changes: unknown, index: unknown) => {
      if (!(uri instanceof monaco.Uri) || !Array.isArray(changes) || typeof index !== 'number')
        return
      const model = monaco.editor.getModel(uri)
      const original = bases.get(uri.path)
      const change: unknown = changes[index]
      if (!model || original === undefined || !isLineChange(change)) return
      const { range, text } = revertEdit(
        original.split(/\r?\n/),
        model.getLinesContent(),
        change,
        model.getEOL()
      )
      model.pushStackElement()
      model.pushEditOperations([], [{ range, text }], () => null)
      model.pushStackElement()
    }
  )
}

/** Reads `file`'s base again; true when it now has one and didn't, or the other way round. */
async function reread(base: ChangeMarkerBase, file: monaco.Uri): Promise<boolean> {
  const { scheme, bases } = SETS[base]
  const text = await window.desktop.readBaseText(file.fsPath, base).catch(() => null)
  if (text === null) return false
  if (text.status === 'none') return bases.delete(file.path)
  const had = bases.has(file.path)
  if (bases.get(file.path) === text.text) return false
  bases.set(file.path, text.text)
  if (had) changed.fire(api.Uri.from({ scheme, path: file.path }))
  return !had
}

/** Reads every open file's bases again: HEAD moved, a file was added, a branch switched or its pull request opened. */
async function refresh(): Promise<void> {
  const open = monaco.editor
    .getModels()
    .map((model) => model.uri)
    .filter((uri) => uri.scheme === 'file')
  const [head, pullRequest] = await Promise.all([
    Promise.all(open.map((file) => reread('head', file))),
    Promise.all(open.map((file) => reread('pull-request', file)))
  ])
  // VS Code asks a provider only for files whose base changed; a new one asks for every file.
  if (head.some(Boolean)) {
    Object.assign(sourceControl, { quickDiffProvider: undefined })
    sourceControl.quickDiffProvider = headProvider
  }
  if (pullRequest.some(Boolean)) {
    Object.assign(sourceControl, { secondaryQuickDiffProvider: undefined })
    sourceControl.secondaryQuickDiffProvider = pullRequestProvider
  }
}

void updateUserConfiguration(
  JSON.stringify({
    // Solid bars in the gutter only, as in JetBrains IDEs.
    'scm.diffDecorations': 'gutter',
    'scm.diffDecorationsGutterPattern': { added: false, modified: false }
  })
)

const onFocus = (): void => void refresh()
let watchers = 0
let unsubscribe = (): void => undefined

/** Keeps the markers current while an editor is shown: on window focus and whenever git's changes do. */
export function watchChangeMarkers(): () => void {
  watchers += 1
  if (watchers === 1) {
    // Git may have moved while no editor was shown.
    void refresh()
    window.addEventListener('focus', onFocus)
    unsubscribe = useSourceControlStore.subscribe((state, previous) => {
      if (state.groups !== previous.groups) void refresh()
    })
  }
  return () => {
    watchers -= 1
    if (watchers > 0) return
    window.removeEventListener('focus', onFocus)
    unsubscribe()
  }
}
