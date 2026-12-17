import type { Notice } from './notice'
import type { PhpServer } from './settings-api'

/** The languages PHP's server serves, whichever one Settings choose. */
export const PHP_LANGUAGES = ['php']

/** The oldest Phpactor release that loads a project's `.phpactor.json` only once the user trusts it. */
export const PHPACTOR_MINIMUM = '2025.10.17.0'

/** The two blocks a server's entry in language-servers.json may set. */
export const LANGUAGE_SERVER_OPTION_BLOCKS = ['settings', 'initializationOptions'] as const
export type LanguageServerOptionBlock = (typeof LANGUAGE_SERVER_OPTION_BLOCKS)[number]

export type LanguageServerSettingsView = {
  /** What is wrong with language-servers.json (the last good options stay in force), or null. */
  notice: Notice | null
}

/** Where Intelephense's licence key comes from: the files it reads, or language-servers.json. */
export type IntelephenseLicence = {
  /** The files looked for, in order. */
  searched: string[]
  /** The first of them that exists, or null. */
  found: string | null
  /** language-servers.json sets `licenceKey` itself, which then wins over the files. */
  fromSettings: boolean
}

/** One language server as Settings shows it. */
export type LanguageServerOverview = {
  /** Its name, the key of its entry in language-servers.json. */
  name: string
  languages: string[]
  /** Shipped with the app, found on this machine (the file it runs), or missing with how to install it. */
  command:
    | { kind: 'bundled' }
    | { kind: 'found'; file: string }
    | { kind: 'missing'; message: string }
  /** The blocks language-servers.json sets for it. */
  user: LanguageServerOptionBlock[]
  /** The blocks the open workspace's file sets for it. */
  workspace: LanguageServerOptionBlock[]
  /** Options in the workspace file it doesn't take, as dotted paths. */
  refused: string[]
  /** Only for PHP: the server Settings choose, which `command` describes. */
  phpServer?: PhpServer
  /** Only for PHP while Intelephense is chosen. */
  licence?: IntelephenseLicence
}

/** Every language server, and what is wrong with the workspace file's `languageServers` block. */
export type LanguageServersOverview = {
  servers: LanguageServerOverview[]
  /** Entries in the workspace's block it can't use (an unknown server, a stray block), one line each. */
  workspaceProblems: string[]
}

export const LANGUAGE_SERVER_SETTINGS_CHANNELS = {
  get: 'language-server-settings:get',
  overview: 'language-server-settings:overview',
  changed: 'language-server-settings:changed',
  openFile: 'language-server-settings:open-file',
  showFile: 'language-server-settings:show-file'
} as const

export type LanguageServerSettingsApi = {
  getLanguageServerSettings: () => Promise<LanguageServerSettingsView>
  /** Every language server, with what is set for it; asks each one's command, so it can take a while. */
  getLanguageServerOverview: () => Promise<LanguageServersOverview>
  /** language-servers.json or the workspace's options changed. */
  subscribeLanguageServerSettings: (
    callback: (view: LanguageServerSettingsView) => void
  ) => () => void
  /** Creates language-servers.json with an explanation if it is missing; resolves to its path. */
  openLanguageServersFile: () => Promise<string>
  /** File → Preferences → Open Language Servers (JSON) asks the window to open the file at this path. */
  subscribeShowLanguageServersFile: (callback: (path: string) => void) => () => void
}
