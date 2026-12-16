import { app, BrowserWindow } from 'electron'
import { type FSWatcher, watch } from 'node:fs'
import { basename, dirname } from 'node:path'
import {
  LANGUAGE_SERVER_OPTION_BLOCKS,
  LANGUAGE_SERVER_SETTINGS_CHANNELS,
  type LanguageServerOptionBlock,
  type LanguageServerOverview,
  type LanguageServerSettingsView,
  type LanguageServersOverview,
  PHP_LANGUAGES
} from '../../shared/language-server-settings-api'
import { settingsStore } from '../settings/settings-store'
import { UserConfigFile } from '../settings/user-config-file'
import { workspaceStore } from '../workspace/workspace-store'
import {
  mergeOptions,
  type OptionsByServer,
  parseLanguageServersFile,
  parseWorkspaceOptions,
  type ServerOptions
} from './language-server-options'
import {
  intelephenseLicence,
  type LanguageServerDefinition,
  languageServers,
  PHPACTOR,
  type ServerConfiguration
} from './language-server-registry'
import { languageServerSessions } from './language-server-sessions'

const serverNames = (): string[] => languageServers().map((server) => server.name)

/** language-servers.json as the app first writes it: an empty object under an explanation. */
function languageServersTemplate(): string {
  return `// Options for the language servers, keyed by server name: ${serverNames().join(', ')}.
// Each takes "settings" (what the server reads as its workspace configuration; a change reaches
// running servers on save) and "initializationOptions" (sent as it starts; a change restarts it).
// Both are merged over the app's own options. A workspace file may set the same in "languageServers",
// except options that name programs, paths or the environment, or that run the project's code.
// For example:
//   "PHP": { "settings": { "intelephense": { "environment": { "phpVersion": "8.3" } } } },
//   "Go": { "initializationOptions": { "buildFlags": ["-tags=integration"] } },
//   "Python": { "settings": { "ty": { "configuration": { "rules": { "unresolved-import": "warn" } } } } }
{
}
`
}

class LanguageServersFile extends UserConfigFile<OptionsByServer, LanguageServerSettingsView> {
  /** The options in force: the file's, or the last good ones while it doesn't parse. */
  async options(): Promise<OptionsByServer> {
    await this.view()
    return this.state
  }
}

/** The user's language-servers.json, reloaded whenever the file changes. */
export const languageServersFile = new LanguageServersFile(
  {
    name: 'language-servers.json',
    initial: {},
    template: languageServersTemplate,
    parse: (text, previous) => {
      const { options, problems } = parseLanguageServersFile(text, serverNames())
      // A half-typed edit that doesn't parse keeps the options in force.
      return { state: options ?? previous, problems }
    },
    view: (_options, notice) => ({ notice })
  },
  () => app.getPath('userData')
)

const refusedFor = (name: string) =>
  languageServers().find((server) => server.name === name)?.workspaceRefused ?? {}

/** The open workspace's options, less what a workspace may not set. */
async function workspaceOptions() {
  return parseWorkspaceOptions(
    await workspaceStore.languageServerOptions(),
    serverNames(),
    refusedFor
  )
}

/** Counts option changes, so a merge that one overtakes is made again. */
let optionsGeneration = 0

/**
 * Main's configuration for a server with the user's and the workspace's options merged in. Options
 * changed while they were read are read again, so a slow read never ends in older ones.
 */
async function withOptions(
  definition: LanguageServerDefinition,
  base: ServerConfiguration
): Promise<ServerConfiguration> {
  for (;;) {
    const seen = optionsGeneration
    const configuration = await mergedOnce(definition, base)
    if (seen === optionsGeneration) return configuration
  }
}

async function mergedOnce(
  definition: LanguageServerDefinition,
  base: ServerConfiguration
): Promise<ServerConfiguration> {
  const user = (await languageServersFile.options())[definition.name]
  const workspace = (await workspaceOptions()).options[definition.name]
  const merged = mergeOptions(base, { user, workspace }, definition.owned ?? {})
  return definition.adjust?.(merged) ?? merged
}

/**
 * What a server starts with for `root`: main's own configuration, then language-servers.json, then
 * the workspace's options. Main's is returned too, to merge again when the options change.
 */
export async function serverConfiguration(
  definition: LanguageServerDefinition,
  root: string,
  storage: string,
  excluded: readonly string[]
): Promise<{ base: ServerConfiguration; configuration: ServerConfiguration }> {
  const base = (await definition.configure?.(root, storage, excluded)) ?? {}
  return { base, configuration: await withOptions(definition, base) }
}

const blocksOf = (options: ServerOptions | undefined): LanguageServerOptionBlock[] =>
  LANGUAGE_SERVER_OPTION_BLOCKS.filter((block) => options?.[block] !== undefined)

/** Every server, whether it can run, and what the user and the workspace set for it. */
export async function languageServerOverview(): Promise<LanguageServersOverview> {
  const [user, workspace, settings] = await Promise.all([
    languageServersFile.options(),
    workspaceOptions(),
    // Unreadable, nothing says which PHP server is chosen; the other servers are still listed.
    settingsStore.view().then(
      ({ values }) => values,
      () => null
    )
  ])
  const php = settings?.['languageServers.php.server']
  const servers = await Promise.all(
    languageServers().map(async (listed): Promise<LanguageServerOverview> => {
      const { name, languages } = listed
      const isPhp = languages.some((language) => PHP_LANGUAGES.includes(language))
      // PHP's row shows the server Settings choose; finding Phpactor never starts it.
      const definition = isPhp && php === 'phpactor' ? PHPACTOR : listed
      const command =
        isPhp && php === undefined
          ? ({
              kind: 'missing',
              message: 'Settings couldn’t be read, so no PHP language server is started.'
            } as const)
          : definition.bundled
            ? ({ kind: 'bundled' } as const)
            : await definition.command().then(
                (found) =>
                  'missing' in found
                    ? ({ kind: 'missing', message: found.missing } as const)
                    : ({ kind: 'found', file: found.file } as const),
                (error: unknown) =>
                  ({
                    kind: 'missing',
                    message: error instanceof Error ? error.message : String(error)
                  }) as const
              )
      const licence =
        isPhp && php === 'intelephense'
          ? {
              ...(await intelephenseLicence()),
              fromSettings: user[name]?.initializationOptions?.['licenceKey'] !== undefined
            }
          : undefined
      return {
        name,
        languages,
        command,
        user: blocksOf(user[name]),
        workspace: blocksOf(workspace.options[name]),
        refused: workspace.refused[name] ?? [],
        ...(isPhp && php !== undefined ? { phpServer: php } : {}),
        ...(licence ? { licence } : {})
      }
    })
  )
  return { servers, workspaceProblems: workspace.problems }
}

function applyOptions(): void {
  optionsGeneration += 1
  void languageServerSessions
    .reconfigure(withOptions)
    .catch((error: unknown) => console.error('Applying language server options failed:', error))
}

function tellWindows(view: LanguageServerSettingsView): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(LANGUAGE_SERVER_SETTINGS_CHANNELS.changed, view)
  }
}

const report = (error: unknown): void =>
  console.error("Reading the workspace's language server options failed:", error)

/** Editors save in bursts (write temp, rename); look once they are done. */
const WORKSPACE_RELOAD_DELAY_MS = 75

/** Keeps running servers in step with language-servers.json and the workspace's options. */
export function followLanguageServerSettings(): void {
  // Running servers already have the options of the workspace open when they started.
  let workspaceKey: string | null = null
  const workspaceChanged = async (): Promise<void> => {
    const key = JSON.stringify((await workspaceStore.languageServerOptions()) ?? null)
    if (key === workspaceKey) return
    workspaceKey = key
    applyOptions()
    tellWindows(await languageServersFile.view())
  }

  // The workspace file's folder is watched, since editors often save by replacing the file.
  let watched: { file: string; watcher: FSWatcher } | null = null
  let timer: NodeJS.Timeout | null = null
  const watchFile = (file: string): void => {
    if (watched?.file === file) return
    watched?.watcher.close()
    watched = null
    try {
      const watcher = watch(dirname(file), (_event, name) => {
        if (name !== null && name !== basename(file)) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          workspaceChanged().catch(report)
        }, WORKSPACE_RELOAD_DELAY_MS)
      })
      watcher.on('error', (error) => console.error('Watching the workspace file failed:', error))
      watched = { file, watcher }
    } catch (error) {
      console.error('Watching the workspace file failed:', error)
    }
  }

  languageServersFile.onChange((view) => {
    applyOptions()
    tellWindows(view)
  })
  const followWorkspace = (): void => {
    workspaceStore.currentFile().then(watchFile, report)
    workspaceChanged().catch(report)
  }
  // The workspace open at launch, then each one opened after it.
  followWorkspace()
  workspaceStore.onChange(followWorkspace)
  languageServersFile
    .watch()
    .catch((error: unknown) => console.error('Watching language-servers.json failed:', error))
}
