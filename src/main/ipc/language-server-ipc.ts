import {
  LANGUAGE_SERVER_CHANNELS,
  type LanguageServerConnectResult
} from '../../shared/language-server-api'
import { app, type WebContents } from 'electron'
import { join, relative } from 'node:path'
import { fileRoots } from '../files/file-roots'
import { realpath } from 'node:fs/promises'
import { isPathInside, resolveInsideRoots } from '../files/path-containment'
import { PHP_LANGUAGES } from '../../shared/language-server-settings-api'
import type { PhpServer } from '../../shared/settings-api'
import {
  allLibraryRoots,
  expectedLibraryRoots,
  libraryRoots,
  phpServerNames,
  serverForLanguage
} from '../language-servers/language-server-registry'
import { settingsStore } from '../settings/settings-store'
import { multiRepoServerRoot, rootHolding } from '../language-servers/language-server-root'
import { languageServerSessions } from '../language-servers/language-server-sessions'
import { serverConfiguration } from '../language-servers/language-server-settings'
import { worktreeStore } from '../git/worktree-store'
import { handleTrusted } from './trusted-ipc'

const LANGUAGE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const PHP_SERVER_KEY = 'languageServers.php.server'

/** Each workspace folder with where it really is. */
const realFolders = (folders: string[]) =>
  Promise.all(
    folders.map(async (folder) => ({ folder, real: await realpath(folder).catch(() => folder) }))
  )

/**
 * One server per workspace folder, as in VS Code: it finds the projects inside it itself. A
 * multi-repo folder gets one per repository instead, so opening a file indexes only its repository.
 */
async function serverRoot(
  folder: string,
  realFolder: string,
  file: string
): Promise<string | null> {
  const project = worktreeStore.view().find((each) => each.folder === folder)
  if (project?.repositories === undefined) return folder
  const trees = project.repositories.flatMap((repository) =>
    repository.status === 'git'
      ? repository.worktrees.filter((tree) => !tree.prunable).map((tree) => tree.path)
      : [repository.folder]
  )
  const real = await Promise.all(trees.map((tree) => realpath(tree).catch(() => tree)))
  const root = multiRepoServerRoot(file, realFolder, real)
  // Named through the workspace folder, so the server stops with it as the others do.
  return root !== null && isPathInside(root, realFolder)
    ? join(folder, relative(realFolder, root))
    : root
}

const rootPaths = async (): Promise<string[]> =>
  (await fileRoots.current()).map((root) => root.path)

const readableRoots = async (): Promise<string[]> => [
  ...(await rootPaths()),
  ...(await allLibraryRoots())
]

/** The PHP server Settings choose; refused in fixed words when Settings can't be read. */
async function phpServerChoice(): Promise<PhpServer> {
  const { values } = await settingsStore.view().catch(() => {
    throw new Error('Settings couldn’t be read, so no PHP language server was started.')
  })
  return values[PHP_SERVER_KEY]
}

/** Returned when Settings changed the PHP server while a file's server was being worked out. */
const STALE = Symbol('stale')

/** The server for an open file, started if none runs for its root. */
async function connectFile(
  owner: WebContents,
  path: string,
  languageId: string
): Promise<LanguageServerConnectResult | typeof STALE> {
  const php = PHP_LANGUAGES.includes(languageId) ? await phpServerChoice() : undefined
  const stale = (): boolean =>
    php !== undefined && settingsStore.valuesNow()[PHP_SERVER_KEY] !== php
  const definition = serverForLanguage(languageId, php)
  if (!definition) return { kind: 'none' }
  const folders = await rootPaths()
  const real = await resolveInsideRoots(path, folders)
  const realFolder = await realFolders(folders)
  const inside = real === null ? undefined : rootHolding(real, realFolder)
  if (real === null || inside === undefined) {
    // A library source a jump opened is served by the page's server it came from, if still running.
    const library = await resolveInsideRoots(path, await libraryRoots(definition))
    if (library === null) return { kind: 'outside' }
    if (stale()) return STALE
    const connection = languageServerSessions.running(owner, definition.name)
    return connection === null ? { kind: 'none' } : { kind: 'connected', connection }
  }
  const { folder } = inside
  const root = await serverRoot(folder, inside.real, real)
  if (root === null) return { kind: 'none' }
  const command = await definition.command()
  if ('missing' in command)
    return stale() ? STALE : { kind: 'missing', server: definition.name, message: command.missing }
  const refusal = (await definition.startRefusal?.(command)) ?? null
  if (refusal !== null)
    return stale() ? STALE : { kind: 'missing', server: definition.name, message: refusal }
  const excluded = await fileRoots.excludedIn(root)
  // A library folder overlapping a workspace folder would hand its projects to every client.
  const libraries = (await expectedLibraryRoots(definition)).filter(
    (library) =>
      !realFolder.some(
        (each) => isPathInside(each.real, library) || isPathInside(library, each.real)
      )
  )
  // Last before connecting, with nothing awaited between: options changing after this reach
  // the server as one already running.
  const configuration = await serverConfiguration(
    definition,
    root,
    join(app.getPath('userData'), 'language-servers'),
    excluded
  )
  if (stale()) return STALE
  return {
    kind: 'connected',
    connection: languageServerSessions.connect(
      owner,
      definition,
      command,
      root,
      folder,
      configuration,
      libraries,
      excluded
    )
  }
}

export function registerLanguageServerIpc(): void {
  // A confirmed change of PHP server stops PHP's servers, whichever runs; the page starts its PHP
  // files again on the chosen one.
  let php = settingsStore.valuesNow()[PHP_SERVER_KEY]
  settingsStore.onChange(({ values }) => {
    if (values[PHP_SERVER_KEY] === php) return
    php = values[PHP_SERVER_KEY]
    void languageServerSessions.stopServers(phpServerNames())
  })
  fileRoots.onChange(() => {
    void rootPaths().then((folders) => languageServerSessions.keepInside(folders))
    void languageServerSessions.restartExcluding((root) => fileRoots.excludedIn(root))
  })

  handleTrusted(
    LANGUAGE_SERVER_CHANNELS.connect,
    async (event, path, languageId): Promise<LanguageServerConnectResult> => {
      if (
        typeof path !== 'string' ||
        typeof languageId !== 'string' ||
        !LANGUAGE_ID.test(languageId)
      )
        throw new Error('Expected a file path and a language id')
      // A start chosen before Settings changed the PHP server is worked out again for the new one.
      for (;;) {
        const result = await connectFile(event.sender, path, languageId)
        if (result !== STALE) return result
      }
    }
  )

  handleTrusted(LANGUAGE_SERVER_CHANNELS.send, async (event, id, message) => {
    if (typeof id !== 'string') throw new Error('Expected a language server connection id')
    // Documents may be in the workspace or in a server's library sources, which open read-only.
    await languageServerSessions.send(event.sender, id, message, readableRoots)
  })

  handleTrusted(LANGUAGE_SERVER_CHANNELS.disconnect, (event, id) => {
    if (typeof id !== 'string') throw new Error('Expected a language server connection id')
    return languageServerSessions.disconnect(event.sender, id)
  })
}
