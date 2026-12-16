import {
  isEqualOrParent,
  joinPath,
  relativePath
} from '@codingame/monaco-vscode-api/vscode/vs/base/common/resources'
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri'
import { MonacoLanguageClient } from 'monaco-languageclient'
import { commands, Uri, workspace } from 'vscode'
import {
  AbstractMessageReader,
  AbstractMessageWriter,
  type ApplyWorkspaceEditParams,
  ApplyWorkspaceEditRequest,
  type ApplyWorkspaceEditResult,
  type CancellationToken,
  CloseAction,
  type DataCallback,
  type Disposable,
  ErrorAction,
  ExecuteCommandRequest,
  type Message,
  type SymbolInformation,
  WorkDoneProgress,
  WorkDoneProgressCreateRequest,
  type WorkDoneProgressBegin,
  type WorkDoneProgressReport,
  type WorkspaceSymbol as LspWorkspaceSymbol,
  WorkspaceSymbolRequest
} from 'vscode-languageclient/browser'
import { restartDelay } from '@/lib/restart-backoff'
import { useEditorTabStore } from '@/state/editor-tab-store'
import { useLanguageServerStore } from '@/state/language-server-store'
import { notify } from '@/state/notification-store'
import { phpServerChanged, useSettingsStore } from '@/state/settings-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useWorktreeStore } from '@/state/worktree-store'
import { PHP_LANGUAGES } from '../../../../shared/language-server-settings-api'
import { isPlainObject } from '../../../../shared/plain-object'
import type {
  LanguageServerConnection,
  LanguageServerStatus
} from '../../../../shared/language-server-api'
import type { WorkspaceSymbol } from '../../../../shared/workspace-symbol-hits'
import { takeCommandOffers } from './server-command-offers'

/** Messages main relays from one server connection. */
class ConnectionReader extends AbstractMessageReader {
  private callback: DataCallback | undefined

  listen(callback: DataCallback): Disposable {
    this.callback = callback
    return { dispose: () => (this.callback = undefined) }
  }

  receive(message: unknown): void {
    if (isPlainObject(message) && typeof message['jsonrpc'] === 'string') {
      this.callback?.({ ...message, jsonrpc: message['jsonrpc'] })
    }
  }

  closed(): void {
    this.fireClose()
  }
}

class ConnectionWriter extends AbstractMessageWriter {
  /** The id of the client's `initialize` request, whose answer lists the server's commands. */
  initializeId: unknown

  constructor(private readonly id: string) {
    super()
  }

  async write(message: Message): Promise<void> {
    if ('method' in message && message.method === 'initialize' && 'id' in message) {
      this.initializeId = message.id
    }
    try {
      await window.desktop.sendLanguageServerMessage(this.id, message)
    } catch (error) {
      this.fireError([error instanceof Error ? error : new Error(String(error)), message, 1])
    }
  }

  end(): void {}
}

type Client = {
  connection: LanguageServerConnection
  reader: ConnectionReader
  writer: ConnectionWriter
  client: MonacoLanguageClient
  files: Set<string>
  state: 'starting' | 'ready'
  /** The server's work in progress (indexing), by its token, in the order it began. */
  progress: Map<string | number, { title: string; message?: string; percentage?: number }>
  /** The commands its server offers, by the registration offering them; the page runs them for it. */
  commands: Map<string, string[]>
}

const clients = new Map<string, Client>()
/** Connections given back to main, whose client waits for main to report the server gone. */
const closing = new Map<string, Client>()
/** Connections the page gave back; one main hands out again is already stopping, so it is asked anew. */
const released = new Set<string>()
/** Which connection each open file uses. */
const fileConnections = new Map<string, string>()
/** Files whose tab is open and that have or are getting a server, so a late connection to a closed tab is dropped. */
const wanted = new Set<string>()
/** Each open file's language, to connect it again when its server restarts or its folder comes back. */
const fileLanguages = new Map<string, string>()
/** Open files whose last ask ended without a server, to ask again when that may have changed. */
const unserved = new Set<string>()
/** Each open file's latest ask, so only that one's answer counts. */
const asks = new Map<string, number>()
/** Servers that aren't installed are reported once each. */
const reportedMissing = new Set<string>()
/** When each server (per project root) crashed, oldest first. */
const crashes = new Map<string, number[]>()

const showStatus = (
  paths: Iterable<string>,
  server: string,
  state: 'starting' | 'ready' | 'restarting' | 'failed',
  progress?: string
) =>
  useLanguageServerStore
    .getState()
    .setFiles(paths, { server, state, ...(progress === undefined ? {} : { progress }) })

/** The latest work the server reported, as "Indexing 120/400 files 30%". */
function progressText(entry: Client): string | undefined {
  const work = [...entry.progress.values()].at(-1)
  if (!work) return undefined
  const percentage = work.percentage === undefined ? '' : ` ${String(Math.round(work.percentage))}%`
  return `${work.title}${work.message ? ` ${work.message}` : ''}${percentage}`
}

const showClientStatus = (entry: Client, paths: Iterable<string> = entry.files) =>
  showStatus(paths, entry.connection.server, entry.state, progressText(entry))

/** Shows the work the server announced under `token` until it ends. */
function trackProgress(entry: Client, token: string | number): void {
  const listener = entry.client.onProgress(
    WorkDoneProgress.type,
    token,
    (value: WorkDoneProgressBegin | WorkDoneProgressReport | { kind: 'end' }) => {
      if (value.kind === 'end') {
        entry.progress.delete(token)
        listener.dispose()
      } else {
        const work = entry.progress.get(token) ?? { title: '' }
        entry.progress.set(token, {
          title: value.kind === 'begin' ? value.title : work.title,
          ...((value.message ?? work.message) === undefined
            ? {}
            : { message: value.message ?? work.message }),
          ...((value.percentage ?? work.percentage) === undefined
            ? {}
            : { percentage: value.percentage ?? work.percentage })
        })
      }
      if (clients.get(entry.connection.id) === entry) showClientStatus(entry)
    }
  )
}

/** A crashed server is started again for its open files after a pause, until it crashes too often. */
function restartAfterCrash(entry: Client, log: string | undefined): void {
  const { server, root } = entry.connection
  const files = [...entry.files]
  const key = `${server}\0${root}`
  const earlier = crashes.get(key) ?? []
  const now = Date.now()
  const delay = restartDelay(earlier, now)
  crashes.set(key, [...earlier, now])
  if (delay === null) {
    showStatus(files, server, 'failed')
    // No longer restarted, but a change of server in Settings or a recheck asks again.
    for (const path of files) if (wanted.has(path)) unserved.add(path)
    notify({
      severity: 'error',
      title: `The ${server} language server keeps stopping`,
      body: [log, 'It is no longer restarted; close and reopen a file to start it again.']
        .filter(Boolean)
        .join('\n')
    })
    return
  }
  showStatus(files, server, 'restarting')
  setTimeout(() => {
    for (const path of files) {
      const language = fileLanguages.get(path)
      // Closed while it waited, or already connected again.
      if (!wanted.has(path) || language === undefined || fileConnections.has(path)) continue
      wanted.delete(path)
      void attachLanguageServer(path, language)
    }
  }, delay)
}

window.desktop.subscribeLanguageServerMessages((id, message) => {
  const entry = clients.get(id)
  if (!entry) return
  if (!isPlainObject(message)) {
    entry.reader.receive(message)
    return
  }
  const taken = takeCommandOffers(message, entry.writer.initializeId)
  for (const registration of taken.offers.unregistered) entry.commands.delete(registration)
  for (const { id: registration, commands: names } of taken.offers.registered) {
    entry.commands.set(registration, names)
    for (const name of names) registerServerCommand(name, entry.connection.server)
  }
  entry.reader.receive(taken.message)
})

const offersCommand = (entry: Client, name: string): boolean =>
  [...entry.commands.values()].some((names) => names.includes(name))

/** The files a command's arguments name, as `file:` URIs anywhere in them. */
function namedFiles(value: unknown): string[] {
  if (typeof value === 'string') return value.startsWith('file:') ? [Uri.parse(value).fsPath] : []
  if (Array.isArray(value)) return value.flatMap(namedFiles)
  if (isPlainObject(value)) return Object.values(value).flatMap(namedFiles)
  return []
}

/** Where `uri` is once the edit's moves (of it or a folder holding it) are done; null if deleted. */
function afterMoves(
  uri: URI,
  changes: ApplyWorkspaceEditParams['edit']['documentChanges']
): URI | null {
  let now: URI | null = uri
  for (const change of changes ?? []) {
    if (now === null || !('kind' in change) || change.kind === 'create') continue
    const from = URI.parse(change.kind === 'rename' ? change.oldUri : change.uri)
    const inside: string | undefined = isEqualOrParent(now, from)
      ? relativePath(from, now)
      : undefined
    if (inside === undefined) continue
    if (change.kind === 'delete') now = null
    else now = inside === '' ? URI.parse(change.newUri) : joinPath(URI.parse(change.newUri), inside)
  }
  return now
}

/**
 * Applies a server's workspace edit to the workspace. A file it changes that has no tab is saved at
 * once, as VS Code does after a refactoring: nothing would show it unsaved. A tab's file keeps the
 * edit unsaved in the tab.
 */
async function applyServerEdit(
  client: MonacoLanguageClient,
  params: ApplyWorkspaceEditParams
): Promise<ApplyWorkspaceEditResult> {
  try {
    const edit = await client.protocol2CodeConverter.asWorkspaceEdit(params.edit)
    if (!(await workspace.applyEdit(edit))) return { applied: false }
    const { tabs } = useEditorTabStore.getState()
    // A file moved after its text was edited is saved where it went (a tab there follows it).
    const untabbed = edit
      .entries()
      .flatMap(([uri]) => afterMoves(URI.from(uri), params.edit.documentChanges) ?? [])
      .filter((uri) => uri.scheme === 'file' && !tabs.some((tab) => tab.path === uri.fsPath))
    await Promise.all(
      untabbed.map(async (uri) => {
        await (await workspace.openTextDocument(Uri.from(uri))).save()
      })
    )
    return { applied: true }
  } catch (error) {
    return { applied: false, failureReason: error instanceof Error ? error.message : String(error) }
  }
}

/** Server commands registered for the window, each once whichever servers offer it. */
const registeredCommands = new Set<string>()

/** A server's command whose name is already the editor's own stays the editor's; the rest are taken. */
function registerServerCommand(name: string, server: string): void {
  if (registeredCommands.has(name)) return
  registeredCommands.add(name)
  try {
    commands.registerCommand(name, (...args: unknown[]) => runServerCommand(name, args))
  } catch (error) {
    console.warn(`The ${server} language server's command ${name} isn't available:`, error)
  }
}

/** The server offering a command that serves `path`: the one its tab uses, else the deepest root holding it. */
function serverFor(path: string, offering: Client[]): Client | undefined {
  const connection = fileConnections.get(path)
  const attached = offering.find((each) => each.connection.id === connection)
  if (attached) return attached
  const file = URI.file(path)
  return offering
    .filter((each) => isEqualOrParent(file, URI.file(each.connection.root)))
    .toSorted((a, b) => b.connection.root.length - a.connection.root.length)[0]
}

/**
 * Runs a server command on the server of a file its arguments name, never another root's; with no
 * file named, on the active editor file's server (where code actions and lenses are picked), else
 * on the latest one started that offers it.
 */
async function runServerCommand(name: string, args: unknown[]): Promise<unknown> {
  const offering = [...clients.values()].filter((entry) => offersCommand(entry, name))
  const named = namedFiles(args)
  const { activePath } = useEditorTabStore.getState()
  const entry =
    named.length > 0
      ? named.map((path) => serverFor(path, offering)).find((each) => each !== undefined)
      : ((activePath === null ? undefined : serverFor(activePath, offering)) ?? offering.at(-1))
  if (!entry) {
    notify({
      severity: 'info',
      title:
        named.length > 0
          ? 'No running language server for the files this command names offers it'
          : 'No running language server offers this command',
      body: name
    })
    return undefined
  }
  try {
    return await entry.client.sendRequest(ExecuteCommandRequest.type, {
      command: name,
      arguments: args
    })
  } catch (error) {
    notify({
      severity: 'error',
      title: `The ${entry.connection.server} language server couldn't run ${name}`,
      body: error instanceof Error ? error.message : String(error)
    })
    return undefined
  }
}
window.desktop.subscribeLanguageServerStatus((status: LanguageServerStatus) => {
  const done = closing.get(status.id)
  if (done && (status.state === 'failed' || status.state === 'stopped')) {
    closing.delete(status.id)
    done.reader.closed()
    return
  }
  const entry = clients.get(status.id)
  if (!entry) return
  if (status.state === 'starting' || status.state === 'ready') {
    entry.state = status.state
    showClientStatus(entry)
    return
  }
  if (status.state !== 'failed' && status.state !== 'stopped') return
  clients.delete(status.id)
  for (const path of entry.files) fileConnections.delete(path)
  entry.reader.closed()
  if (status.state === 'failed') restartAfterCrash(entry, status.message)
  else {
    // Main stopped it (its folder left the workspace, or its exclusions changed): the tabs connect
    // again, to a fresh server while the folder is still there.
    for (const path of entry.files) wanted.delete(path)
    useLanguageServerStore.getState().clearFiles(entry.files)
    for (const path of entry.files) {
      const language = fileLanguages.get(path)
      if (language !== undefined) void attachLanguageServer(path, language)
    }
  }
})

/**
 * Open files of these languages whose last ask ended without a server (none installed, refused, or
 * the ask failed) ask main again. One still being asked isn't: main answers it with the server in force.
 */
export function reattachUnconnected(languages: readonly string[]): void {
  for (const path of unserved) {
    const language = fileLanguages.get(path)
    if (language === undefined || !languages.includes(language)) continue
    unserved.delete(path)
    wanted.delete(path)
    void attachLanguageServer(path, language)
  }
}
// PHP's files that found no server try again once main's settings are read and whenever its choice
// changes; main stops the running ones itself.
useSettingsStore.subscribe((state, previous) => {
  if (phpServerChanged(state, previous)) reattachUnconnected(PHP_LANGUAGES)
})

/** Open files left without a server because their folder left the workspace try again. */
function reattachOutside(): void {
  for (const [path, language] of fileLanguages) {
    if (!wanted.has(path)) void attachLanguageServer(path, language)
  }
}
useWorkspaceStore.subscribe((state, previous) => {
  if (state.workspace !== previous.workspace) reattachOutside()
})
useWorktreeStore.subscribe((state, previous) => {
  if (state.projects !== previous.projects) reattachOutside()
})

function startClient(connection: LanguageServerConnection): Client {
  const reader = new ConnectionReader()
  const writer = new ConnectionWriter(connection.id)
  const root = Uri.file(connection.root)
  const client = new MonacoLanguageClient({
    name: `${connection.server} (${connection.root})`,
    clientOptions: {
      documentSelector: [connection.root, ...connection.libraries].flatMap((folder) =>
        connection.languages.map((language) => ({
          language,
          scheme: 'file',
          pattern: { baseUri: Uri.file(folder).toString(), pattern: '**/*' }
        }))
      ),
      workspaceFolder: { uri: root, name: connection.root, index: 0 },
      // Main owns the server's lifetime and reports how it ended; the client never restarts it.
      errorHandler: {
        error: () => ({ action: ErrorAction.Continue }),
        closed: () => ({ action: CloseAction.DoNotRestart, handled: true })
      }
    },
    messageTransports: { reader, writer }
  })
  const entry: Client = {
    connection,
    reader,
    writer,
    client,
    files: new Set(),
    state: 'starting',
    progress: new Map(),
    commands: new Map()
  }
  clients.set(connection.id, entry)
  // The client sends `initialized` before its own progress handler is in place, and a server that
  // asks for progress at once (Intelephense, as it starts indexing) got an error and crashed. Ours
  // is in place before `initialized` and, set again once started, replaces the client's own.
  const handleRequests = () => {
    client.onRequest(WorkDoneProgressCreateRequest.type, ({ token }) => trackProgress(entry, token))
    client.onRequest(ApplyWorkspaceEditRequest.type, (params) => applyServerEdit(client, params))
  }
  handleRequests()
  client
    .start()
    .then(handleRequests)
    .catch((error: unknown) => {
      console.error(`Starting ${connection.server} failed:`, error)
      // Gone already: its tabs closed, or main reported the server stopped or crashed.
      if (clients.get(connection.id) !== entry) return
      // Its server is given back, so a file opened again starts a new one.
      for (const path of entry.files) fileConnections.delete(path)
      release(connection.id)
      showStatus(entry.files, connection.server, 'failed')
      notify({
        severity: 'error',
        title: `The ${connection.server} language server couldn't be used`,
        body: [
          `Its editor client for ${connection.root} didn't start: ${error instanceof Error ? error.message : String(error)}`,
          'Close and reopen its files to try again.'
        ].join('\n')
      })
    })
  return entry
}

/**
 * Gives the connection back to main, which shuts its server down. The client stays until main says
 * the server is gone: it must not stop the server itself, and nothing may reuse the connection.
 */
function release(id: string): void {
  released.add(id)
  const entry = clients.get(id)
  if (entry) {
    clients.delete(id)
    closing.set(id, entry)
  }
  window.desktop.disconnectLanguageServer(id).catch((error: unknown) => {
    console.error('Stopping a language server failed:', error)
    closing.delete(id)
    entry?.reader.closed()
  })
}

/** Main's connection for the file, asked again while it names one the page already gave back. */
async function connect(path: string, languageId: string) {
  for (;;) {
    const result = await window.desktop.connectLanguageServer(path, languageId)
    if (result.kind !== 'connected' || !released.has(result.connection.id)) return result
  }
}

/** Gives an open file its language server, starting one for its project when none runs. */
export async function attachLanguageServer(path: string, languageId: string): Promise<void> {
  if (wanted.has(path)) return
  wanted.add(path)
  fileLanguages.set(path, languageId)
  const ask = (asks.get(path) ?? 0) + 1
  asks.set(path, ask)
  unserved.delete(path)
  // Ended without a server, while the tab is open and no later ask has taken over.
  const leftUnserved = (): void => {
    if (asks.get(path) === ask && wanted.has(path)) unserved.add(path)
  }
  try {
    const result = await connect(path, languageId)
    if (result.kind === 'outside') {
      wanted.delete(path)
      return
    }
    if (result.kind === 'missing' && !reportedMissing.has(result.server)) {
      reportedMissing.add(result.server)
      notify({
        severity: 'info',
        title: `No ${result.server} language server`,
        body: result.message
      })
    }
    if (result.kind !== 'connected') {
      leftUnserved()
      return
    }
    const { id } = result.connection
    if (!wanted.has(path)) {
      // The tab closed while main started the server; it is given back unless another file uses it.
      if (!clients.get(id)?.files.size) release(id)
      return
    }
    const entry = clients.get(result.connection.id) ?? startClient(result.connection)
    entry.files.add(path)
    fileConnections.set(path, result.connection.id)
    showClientStatus(entry, [path])
  } catch (error) {
    console.error(`Connecting ${path} to its language server failed:`, error)
    leftUnserved()
  }
}

/** The file's tab closed; its server stops once none of its files is open. */
export function detachLanguageServer(path: string): void {
  wanted.delete(path)
  unserved.delete(path)
  asks.delete(path)
  fileLanguages.delete(path)
  useLanguageServerStore.getState().clearFiles([path])
  const id = fileConnections.get(path)
  if (id === undefined) return
  fileConnections.delete(path)
  const entry = clients.get(id)
  if (!entry) return
  entry.files.delete(path)
  if (entry.files.size === 0) release(id)
}

const toSymbol = ({
  name,
  kind,
  containerName,
  location
}: SymbolInformation | LspWorkspaceSymbol) => {
  const range = 'range' in location ? location.range : null
  return {
    name,
    kind,
    container: containerName ? containerName : null,
    path: Uri.parse(location.uri).fsPath,
    line: range === null ? null : range.start.line + 1,
    column: range === null ? null : range.start.character + 1
  } satisfies WorkspaceSymbol
}

/** Each ready language server's `workspace/symbol` answer, one list per server; a failing one adds nothing. */
export function findWorkspaceSymbols(
  query: string,
  token: CancellationToken
): Promise<WorkspaceSymbol[][]> {
  const ready = [...clients.values()].filter((entry) => entry.state === 'ready')
  return Promise.all(
    ready.map(async ({ client, connection }) => {
      try {
        const symbols = await client.sendRequest(WorkspaceSymbolRequest.type, { query }, token)
        return (symbols ?? []).map(toSymbol)
      } catch (error) {
        if (!token.isCancellationRequested)
          console.warn(`${connection.server} couldn't list symbols:`, error)
        return []
      }
    })
  )
}
