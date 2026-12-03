import { app, BrowserWindow } from 'electron'
import {
  LANGUAGE_SERVER_OPTION_BLOCKS,
  LANGUAGE_SERVER_SETTINGS_CHANNELS,
  type LanguageServerOptionBlock,
  type LanguageServerOverview,
  type LanguageServerSettingsView
} from '../../shared/language-server-settings-api'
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

/** Main's configuration for a server with the user's and the workspace's options merged in. */
async function withOptions(
  definition: LanguageServerDefinition,
  base: ServerConfiguration
): Promise<ServerConfiguration> {
  const layers = [
    (await languageServersFile.options())[definition.name],
    (await workspaceOptions()).options[definition.name]
  ].filter((layer): layer is ServerOptions => layer !== undefined)
  const merged = mergeOptions(base, layers, definition.owned ?? {})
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
export async function languageServerOverview(): Promise<LanguageServerOverview[]> {
  const [user, workspace] = await Promise.all([languageServersFile.options(), workspaceOptions()])
  return Promise.all(
    languageServers().map(async (definition): Promise<LanguageServerOverview> => {
      const { name, languages } = definition
      const command = definition.bundled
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
        name === 'PHP'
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
        ...(licence ? { licence } : {})
      }
    })
  )
}

function applyOptions(): void {
  void languageServerSessions
    .reconfigure(withOptions)
    .catch((error: unknown) => console.error('Applying language server options failed:', error))
}

function tellWindows(view: LanguageServerSettingsView): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(LANGUAGE_SERVER_SETTINGS_CHANNELS.changed, view)
  }
}

/** Keeps running servers in step with language-servers.json and the workspace's options. */
export function followLanguageServerSettings(): void {
  // Running servers already have the options of the workspace open when they started.
  let workspaceKey: string | null = null
  languageServersFile.onChange((view) => {
    applyOptions()
    tellWindows(view)
  })
  workspaceStore.onChange(() => {
    void workspaceStore.languageServerOptions().then(async (options) => {
      const key = JSON.stringify(options ?? null)
      if (key === workspaceKey) return
      workspaceKey = key
      applyOptions()
      tellWindows(await languageServersFile.view())
    })
  })
  languageServersFile
    .watch()
    .catch((error: unknown) => console.error('Watching language-servers.json failed:', error))
}
