import type { AgentProfile, AgentProvider } from './agent-api'
import type { AgentSandbox } from './agent-sandboxes'
import type { AgentSound } from './agent-sound-catalog'
import type { Notice } from './notice'
import type { APP_THEMES } from './themes/app-theme-catalog'
import type { EDITOR_THEMES } from './themes/editor-theme-catalog'
import type { TERMINAL_THEMES } from './themes/terminal-theme-catalog'

/** Every user setting with its value; `settings.json` holds only the ones the user changed. */
export type Settings = {
  'agents.sandboxes': AgentSandbox[]
  'agents.hatfield': AgentProfile
  'agents.claude': AgentProfile
  'agents.agy': AgentProfile
  /** Off for a harness the user doesn't have: the app never starts, reads or offers it. */
  'agents.hatfield.enabled': boolean
  'agents.claude.enabled': boolean
  'agents.agy.enabled': boolean
  /** How many open workers one assistant may have started; 0 turns workers off. */
  'agents.workersPerLead': number
  /** Seconds between restored Hatfield sessions starting after a restart; 0 starts them back to back. */
  'agents.hatfieldRestoreDelaySeconds': number
  /** The agent a new workspace chat runs on. */
  'chat.provider': ChatProvider
  /** The model for a new Claude chat and Brief me: the last one chosen in the panel or Settings. */
  'chat.model': string
  /** The reasoning effort for a new Claude chat and Brief me, chosen like the model. */
  'chat.effort': string
  /** The model for a new Hatfield chat, as `provider/model`; empty for Hatfield's default. */
  'chat.hatfield.model': string
  /** The reasoning effort for a new Hatfield chat; empty for Hatfield's default. */
  'chat.hatfield.effort': string
  /** The agent that writes commit messages; only Claude Code for now. */
  'git.commitMessage.provider': CommitMessageProvider
  /** The model the commit message agent runs on. */
  'git.commitMessage.model': string
  /** The commit message agent's reasoning effort. */
  'git.commitMessage.effort': string
  /** The model Hatfield writes commit messages on, as `provider/model`; empty for Hatfield's default. */
  'git.commitMessage.hatfield.model': string
  /** Hatfield's reasoning effort for commit messages; empty for Hatfield's default. */
  'git.commitMessage.hatfield.effort': string
  /** The user's own rules for commit messages, added to the agent's prompt. */
  'git.commitMessage.instructions': string
  /** Off removes Search Memory: nothing ever calls Librarian. */
  'memory.enabled': boolean
  /** Librarian's full HTTP(S) MCP endpoint for memory search; empty turns memory search off. */
  'memory.librarianUrl': string
  /** How long one memory search or recall may take, in seconds. */
  'memory.librarianTimeoutSeconds': number
  /** The environment variable holding Librarian's bearer token; empty for an anonymous server. */
  'memory.librarianTokenVariable': string
  /** Off removes the Tasks view: nothing reads task boards, history or task details. */
  'tasks.enabled': boolean
  /** Off removes the GitHub view: Attention, Repositories, Dependabot alerts and Brief me. */
  'github.enabled': boolean
  'notifications.agentSounds': boolean
  'notifications.completedSound': AgentSound
  'notifications.needsInputSound': AgentSound
  'notifications.failedSound': AgentSound
  'app.fontFamily': string
  'app.fontSize': number
  'terminal.fontFamily': string
  'terminal.fontSize': number
  /** Line height as a multiple of the font size. */
  'terminal.lineHeight': number
  /** Draw terminals with WebGL; off uses the slower DOM renderer, for GPUs that render them wrong. */
  'terminal.gpuAcceleration': boolean
  'terminal.trimLeadingWhitespaceOnCopy': boolean
  'editor.fontFamily': string
  'editor.fontSize': number
  /** Line height as a multiple of the font size. */
  'editor.lineHeight': number
  /** Show who last changed the caret's line, and why, at its end. */
  'editor.gitBlame': boolean
  /** The PHP language server: the bundled Intelephense, or the user's own Phpactor from PATH. */
  'languageServers.php.server': PhpServer
  'workbench.iconTheme': IconTheme
  /** The UI chrome's colours, text styles and shapes. */
  'workbench.colorTheme': AppThemeId
  /** Syntax, editor and diff colours. */
  'editor.colorTheme': EditorThemeId
  /** Terminal background, text and ANSI colours. */
  'terminal.colorTheme': TerminalThemeId
}

export type SettingKey = keyof Settings

/** Whether the harness is turned on in Settings. */
export const agentEnabled = (values: Settings, provider: AgentProvider): boolean =>
  values[`agents.${provider}.enabled`]

/** The agent behind the workspace chat, launched from its profile in Settings. */
export type ChatProvider = 'claude' | 'hatfield'

export const CHAT_PROVIDERS: readonly { value: ChatProvider; name: string }[] = [
  { value: 'claude', name: 'Claude Code' },
  { value: 'hatfield', name: 'Hatfield' }
]

/** Each chat agent's own model and effort settings: neither is ever sent the other's ids. */
export const CHAT_CHOICES = {
  claude: { model: 'chat.model', effort: 'chat.effort' },
  hatfield: { model: 'chat.hatfield.model', effort: 'chat.hatfield.effort' }
} as const satisfies Record<ChatProvider, { model: SettingKey; effort: SettingKey }>

/**
 * What windows get in place of a saved chat model or effort shaped like a credential. No such
 * setting accepts it, so it can't be saved or asked about.
 */
export const HIDDEN_CHOICE = '(hidden)'

/** An ACP agent that can write commit messages, each launched from its own profile in Settings. */
export type CommitMessageProvider = 'claude' | 'hatfield'

export const COMMIT_MESSAGE_PROVIDERS: readonly { value: CommitMessageProvider; name: string }[] = [
  { value: 'claude', name: 'Claude Code' },
  { value: 'hatfield', name: 'Hatfield' }
]

/** Claude Code's model aliases, which follow its newest models. */
export const COMMIT_MESSAGE_MODELS: readonly { value: string; name: string }[] = [
  { value: 'haiku', name: 'Haiku (fastest)' },
  { value: 'sonnet', name: 'Sonnet' },
  { value: 'opus', name: 'Opus' },
  { value: 'default', name: 'Claude Code default' }
]

export const COMMIT_MESSAGE_EFFORTS: readonly { value: string; name: string }[] = [
  { value: 'low', name: 'Low (fastest)' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'default', name: 'Model default' }
]

/** Room for a page of rules, not a document. */
export const COMMIT_MESSAGE_INSTRUCTIONS_LIMIT = 4000

/** One PHP language server runs at a time; nothing falls back to the other when it can't. */
export type PhpServer = 'intelephense' | 'phpactor'

export const PHP_SERVERS: readonly { value: PhpServer; name: string }[] = [
  { value: 'intelephense', name: 'Intelephense' },
  { value: 'phpactor', name: 'Phpactor' }
]

export type IconTheme = 'catppuccin' | 'lucide'

export const ICON_THEMES: readonly IconTheme[] = ['catppuccin', 'lucide']

export type AppThemeId = (typeof APP_THEMES)[number]['id']
export type EditorThemeId = (typeof EDITOR_THEMES)[number]['id']
export type TerminalThemeId = (typeof TERMINAL_THEMES)[number]['id']

/** A number setting's allowed values: outside the range it is clamped; the Settings page steps by `step`. */
export type NumberRange = { min: number; max: number; step: number }

export const FONT_SIZE_RANGE: NumberRange = { min: 8, max: 32, step: 1 }

export const LINE_HEIGHT_RANGE: NumberRange = { min: 1, max: 2, step: 0.1 }

export const WORKERS_PER_LEAD_RANGE: NumberRange = { min: 0, max: 8, step: 1 }

export const RESTORE_DELAY_RANGE: NumberRange = { min: 0, max: 10, step: 0.5 }

export const LIBRARIAN_TIMEOUT_RANGE: NumberRange = { min: 1, max: 300, step: 1 }

// The app bundles JetBrains Mono Variable, so the default looks the same whatever fonts are installed.
const MONOSPACE_FONTS =
  "'JetBrains Mono Variable', 'JetBrains Mono', 'Cascadia Code', 'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace"

export const DEFAULT_SETTINGS: Settings = {
  'agents.sandboxes': [],
  'agents.hatfield': { executable: 'hatfield', args: [], env: {} },
  'agents.claude': { executable: 'claude', args: [], env: {} },
  'agents.agy': { executable: 'agy', args: [], env: {} },
  'agents.hatfield.enabled': true,
  'agents.claude.enabled': true,
  'agents.agy.enabled': true,
  'agents.workersPerLead': 4,
  'agents.hatfieldRestoreDelaySeconds': 1.5,
  'chat.provider': 'claude',
  'chat.model': 'haiku',
  'chat.effort': 'medium',
  'chat.hatfield.model': '',
  'chat.hatfield.effort': '',
  'git.commitMessage.provider': 'claude',
  'git.commitMessage.model': 'haiku',
  'git.commitMessage.effort': 'low',
  'git.commitMessage.hatfield.model': '',
  'git.commitMessage.hatfield.effort': '',
  'git.commitMessage.instructions': '',
  'memory.enabled': true,
  // Librarian's standard local endpoint; empty turns memory search off.
  'memory.librarianUrl': 'http://127.0.0.1:8093/_mcp',
  'memory.librarianTimeoutSeconds': 30,
  'memory.librarianTokenVariable': '',
  'tasks.enabled': true,
  'github.enabled': true,
  'notifications.agentSounds': true,
  'notifications.completedSound': 'chime',
  'notifications.needsInputSound': 'double-ring',
  'notifications.failedSound': 'low-alert',
  'app.fontFamily': "'Inter Variable', system-ui, sans-serif",
  'app.fontSize': 14,
  'terminal.fontFamily': MONOSPACE_FONTS,
  'terminal.fontSize': 13,
  'terminal.lineHeight': 1,
  'terminal.gpuAcceleration': true,
  'terminal.trimLeadingWhitespaceOnCopy': false,
  'editor.fontFamily': MONOSPACE_FONTS,
  'editor.fontSize': 13,
  // JetBrains IDEs' default line spacing.
  'editor.lineHeight': 1.2,
  'editor.gitBlame': false,
  'languageServers.php.server': 'intelephense',
  'workbench.iconTheme': 'catppuccin',
  'workbench.colorTheme': 'islands-dark',
  'editor.colorTheme': 'islands-dark',
  'terminal.colorTheme': 'dracula'
}

export type SettingsView = {
  values: Settings
  /** Settings the file sets; the rest are at their defaults. */
  customized: SettingKey[]
  /** False while settings.json can't be read as a JSON object; the Settings page can't change it then. */
  editable: boolean
  /** What is wrong with settings.json (bad values are ignored), or why it couldn't be opened. */
  notice: Notice | null
}

export const SETTINGS_CHANNELS = {
  get: 'settings:get',
  update: 'settings:update',
  openFile: 'settings:open-file',
  changed: 'settings:changed',
  showPage: 'settings:show-page'
} as const

export type SettingsApi = {
  getSettings: () => Promise<SettingsView>
  /** Writes one setting to settings.json, keeping the rest of the file; null resets it to the default. */
  updateSetting: <K extends SettingKey>(key: K, value: Settings[K] | null) => Promise<void>
  /** Opens settings.json in the system's default editor. */
  openSettingsFile: () => Promise<void>
  subscribeSettings: (callback: (settings: SettingsView) => void) => () => void
  /** File → Preferences → Settings asks the window to show the Settings page. */
  subscribeShowSettings: (callback: () => void) => () => void
}
