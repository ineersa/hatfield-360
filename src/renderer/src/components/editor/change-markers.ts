// VS Code's own quick diff (gutter markers, the peek with the previous version, Revert) on the text
// git has for each open file, as its Git extension provides it in VS Code.
import { Codicon } from '@codingame/monaco-vscode-api/vscode/vs/base/common/codicons'
import {
  MenuId,
  MenuRegistry
} from '@codingame/monaco-vscode-api/vscode/vs/platform/actions/common/actions'
import { updateUserConfiguration } from '@codingame/monaco-vscode-configuration-service-override'
import type { Uri } from 'vscode'
import { defaultApi } from 'vscode/localExtensionHost'
import { useSourceControlStore } from '@/state/source-control-store'
import { isPlainObject } from '../../../../shared/plain-object'
import type { ChangeMarkers } from '../../../../shared/settings-api'
import { revertEdit, type LineChange } from './change-revert'
import { monaco } from './monaco-environment'

const SCHEME = 'hatfield-base'
const REVERT = 'hatfield.revertChange'

if (!defaultApi) throw new Error("VS Code's extension API didn't start")
const api = defaultApi

/** Each open file's base text, by its path. */
const bases = new Map<string, string>()
const changed = new api.EventEmitter<Uri>()
let markers: ChangeMarkers = 'head'

api.workspace.registerTextDocumentContentProvider(SCHEME, {
  onDidChange: changed.event,
  provideTextDocumentContent: (uri) => bases.get(uri.path) ?? ''
})
api.workspace.onDidCloseTextDocument((document) => {
  if (document.uri.scheme === SCHEME) bases.delete(document.uri.path)
})

api.scm.createSourceControl('hatfield', 'Git').quickDiffProvider = {
  async provideOriginalResource(uri) {
    if (uri.scheme !== 'file' || markers === 'off') return undefined
    const base = await window.desktop.readBaseText(uri.fsPath, markers)
    if (base.status === 'none') return undefined
    bases.set(uri.path, base.text)
    return uri.with({ scheme: SCHEME })
  }
}

const LINE_FIELDS = [
  'originalStartLineNumber',
  'originalEndLineNumber',
  'modifiedStartLineNumber',
  'modifiedEndLineNumber'
] as const

const isLineChange = (value: unknown): value is LineChange =>
  isPlainObject(value) && LINE_FIELDS.every((field) => Number.isInteger(value[field]))

// VS Code's Git extension contributes Revert to the peek; this page has no menus extension point.
MenuRegistry.appendMenuItem(MenuId.SCMChangeContext, {
  command: { id: REVERT, title: 'Revert Change', icon: Codicon.discard },
  group: 'navigation'
})

// The peek's actions get the file, its changes and which one the peek shows.
monaco.editor.registerCommand(
  REVERT,
  (_accessor, uri: unknown, changes: unknown, index: unknown) => {
    if (!(uri instanceof monaco.Uri) || !Array.isArray(changes) || typeof index !== 'number') return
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

/** Reads every open file's base again: HEAD moved, a branch was switched, or the base setting changed. */
async function refresh(): Promise<void> {
  const against = markers
  if (against === 'off') return
  await Promise.all(
    [...bases.keys()].map(async (path) => {
      const base = await window.desktop.readBaseText(path, against).catch(() => null)
      if (base?.status !== 'text' || bases.get(path) === base.text) return
      bases.set(path, base.text)
      changed.fire(api.Uri.from({ scheme: SCHEME, path }))
    })
  )
}

const configure = (value: ChangeMarkers): Promise<void> =>
  updateUserConfiguration(
    JSON.stringify({
      // Solid bars in the gutter only, as in JetBrains IDEs.
      'scm.diffDecorations': value === 'off' ? 'none' : 'gutter',
      'scm.diffDecorationsGutterPattern': { added: false, modified: false }
    })
  )

/** Sets what the markers compare with, or turns them off. */
export function setChangeMarkers(value: ChangeMarkers): void {
  if (value === markers) return
  // Turned on again, VS Code asks for every open file's base afresh.
  const wasOff = markers === 'off'
  markers = value
  void configure(value)
  if (!wasOff) void refresh()
}

void configure(markers)
useSourceControlStore.subscribe((state, previous) => {
  if (state.groups !== previous.groups) void refresh()
})
window.addEventListener('focus', () => void refresh())
