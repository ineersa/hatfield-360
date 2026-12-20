import {
  applyEdits,
  modify,
  type ParseError,
  parse,
  parseTree,
  printParseErrorCode
} from 'jsonc-parser'
import { isPlainObject } from '../../shared/plain-object'
import type { AgentProfile } from '../../shared/agent-api'
import { checkSandboxes } from '../../shared/agent-sandboxes'
import { checkAgentProfile } from '../../shared/agent-profile'
import { credentialFree } from '../../shared/credential-text'
import { AGENT_SOUND_IDS } from '../../shared/agent-sound-catalog'
import {
  CHAT_CHOICES,
  CHAT_PROVIDERS,
  COMMIT_MESSAGE_INSTRUCTIONS_LIMIT,
  COMMIT_MESSAGE_PROVIDERS,
  DEFAULT_SETTINGS,
  FONT_SIZE_RANGE,
  HIDDEN_CHOICE,
  ICON_THEMES,
  LIBRARIAN_TIMEOUT_RANGE,
  WORKERS_PER_LEAD_RANGE,
  RESTORE_DELAY_RANGE,
  LINE_HEIGHT_RANGE,
  type NumberRange,
  PHP_SERVERS,
  type SettingKey,
  type Settings
} from '../../shared/settings-api'
import { APP_THEMES } from '../../shared/themes/app-theme-catalog'
import { EDITOR_THEMES } from '../../shared/themes/editor-theme-catalog'
import { TERMINAL_THEMES } from '../../shared/themes/terminal-theme-catalog'

export type ParsedSettings = {
  values: Settings
  /** Settings the file sets, in file order. */
  customized: SettingKey[]
  /** The file is a JSON object (or empty) with each key once, so single settings can be written into it. */
  editable: boolean
  /** One line per problem, in file order; empty when the file is fine. */
  problems: string[]
  /** Launch profiles the file sets but that can't be used: nothing may be launched in their place. */
  unusableProfiles: AgentProfileKey[]
}

export type AgentProfileKey =
  | 'agents.hatfield'
  | 'agents.claude'
  | 'agents.agy'
  | 'agents.sandboxes'
const PROFILE_KEYS: readonly AgentProfileKey[] = ['agents.hatfield', 'agents.claude', 'agents.agy']

/** A checked value, or why it was rejected. A clamped value is used but still reported. */
type Checked<T> = { value: T; problem?: string } | { problem: string }

/** Settings with quotes and spaces end up in CSS `font-family`; the length cap keeps a typo from becoming a wall of text. */
const MAX_FONT_FAMILY_LENGTH = 500

function fontFamily(value: unknown): Checked<string> {
  if (typeof value !== 'string' || value.trim() === '') return { problem: 'must be a font name' }
  if (value.length > MAX_FONT_FAMILY_LENGTH) return { problem: 'is too long' }
  // A semicolon or brace would end the CSS declaration it is put into.
  if (/[;{}]/.test(value)) return { problem: 'must not contain ; { or }' }
  return { value: value.trim() }
}

/** Checks a number, clamping it into `range`. */
function inRange({ min, max }: NumberRange): (value: unknown) => Checked<number> {
  return (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return { problem: 'must be a number' }
    const clamped = Math.min(max, Math.max(min, value))
    return clamped === value
      ? { value }
      : { value: clamped, problem: `must be between ${min} and ${max}; using ${clamped}` }
  }
}

/** A number in `range` with no fraction. */
function wholeNumber(range: NumberRange, problem: string): (value: unknown) => Checked<number> {
  return (value) => {
    const checked = inRange(range)(value)
    return 'value' in checked && !Number.isInteger(checked.value) ? { problem } : checked
  }
}

const fontSize = inRange(FONT_SIZE_RANGE)
const lineHeight = inRange(LINE_HEIGHT_RANGE)

/** Checks a value is one of `choices`, or an older name `aliases` maps to one. */
function oneOf<T extends string>(
  choices: readonly T[],
  aliases: Readonly<Partial<Record<string, T>>> = {}
): (value: unknown) => Checked<T> {
  return (value) => {
    const choice =
      choices.find((candidate) => candidate === value) ??
      (typeof value === 'string' && Object.hasOwn(aliases, value) ? aliases[value] : undefined)
    return choice
      ? { value: choice }
      : { problem: `must be one of ${choices.map((name) => `"${name}"`).join(', ')}` }
  }
}

const ids = <T extends string>(themes: readonly { id: T }[]): T[] => themes.map(({ id }) => id)
const agentSound = oneOf(AGENT_SOUND_IDS)
/** The light editor and terminal themes were "light" before they took the app theme's name. */
const LIGHT_THEME_ALIAS = { light: 'islands-light' } as const

function flag(value: unknown): Checked<boolean> {
  return typeof value === 'boolean' ? { value } : { problem: 'must be true or false' }
}

/** A harness, Librarian or view switch: a value that isn't a boolean turns it off, never on. */
function offUnlessTrue(value: unknown): Checked<boolean> {
  return typeof value === 'boolean'
    ? { value }
    : { value: false, problem: 'must be true or false; it is off until fixed' }
}

/** An agent's id for a model or effort level, such as `haiku` or `claude-sonnet-5`. */
function agentOptionId(value: unknown): Checked<string> {
  return typeof value === 'string' && /^[\w.:[\]-]{1,64}$/.test(value)
    ? { value }
    : { problem: 'must be a model or effort id, such as "haiku" or "medium"' }
}

/** A Hatfield model (`provider/model`) or effort id, or empty for Hatfield's default. */
function hatfieldOptionId(value: unknown): Checked<string> {
  return typeof value === 'string' && /^[\w.:@/[\]-]{0,128}$/.test(value)
    ? { value }
    : { problem: 'must be a model or effort id, such as "openai/gpt-5.5" or "medium", or empty' }
}

/** An absolute HTTP(S) endpoint without credentials, query or fragment, or empty for none. */
function librarianUrl(value: unknown): Checked<string> {
  if (typeof value !== 'string') return { problem: 'must be a URL or empty' }
  const url = value.trim()
  if (url === '') return { value: url }
  const problem = {
    problem: 'must be an absolute http(s) URL without credentials, query or fragment'
  }
  if (
    url.length > 2048 ||
    Array.from(url).some((character) => character <= ' ' || character === '\x7f') ||
    !URL.canParse(url)
  )
    return problem
  const parsed = new URL(url)
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    url.includes('?') ||
    url.includes('#')
  )
    return problem
  return { value: url }
}

function environmentVariable(value: unknown): Checked<string> {
  return typeof value === 'string' && /^(?:[A-Za-z_]\w{0,127})?$/.test(value)
    ? { value }
    : { problem: 'must be an environment variable name, such as "LIBRARIAN_TOKEN", or empty' }
}

const CHECKS: { [K in SettingKey]: (value: unknown) => Checked<Settings[K]> } = {
  'agents.sandboxes': checkSandboxes,
  'agents.hatfield': checkAgentProfile,
  'agents.claude': checkAgentProfile,
  'agents.agy': checkAgentProfile,
  'agents.hatfield.enabled': offUnlessTrue,
  'agents.claude.enabled': offUnlessTrue,
  'agents.agy.enabled': offUnlessTrue,
  'agents.workersPerLead': wholeNumber(WORKERS_PER_LEAD_RANGE, 'must be a whole number'),
  'agents.hatfieldRestoreDelaySeconds': inRange(RESTORE_DELAY_RANGE),
  'chat.provider': oneOf(CHAT_PROVIDERS.map(({ value }) => value)),
  'chat.model': agentOptionId,
  'chat.effort': agentOptionId,
  'chat.hatfield.model': hatfieldOptionId,
  'chat.hatfield.effort': hatfieldOptionId,
  'git.commitMessage.provider': oneOf(COMMIT_MESSAGE_PROVIDERS.map(({ value }) => value)),
  'git.commitMessage.model': agentOptionId,
  'git.commitMessage.effort': agentOptionId,
  'git.commitMessage.hatfield.model': hatfieldOptionId,
  'git.commitMessage.hatfield.effort': hatfieldOptionId,
  'git.commitMessage.instructions': (value) =>
    typeof value === 'string' && value.length <= COMMIT_MESSAGE_INSTRUCTIONS_LIMIT
      ? { value }
      : { problem: `must be text of at most ${COMMIT_MESSAGE_INSTRUCTIONS_LIMIT} characters` },
  'memory.enabled': offUnlessTrue,
  'memory.librarianUrl': librarianUrl,
  'memory.librarianTimeoutSeconds': wholeNumber(
    LIBRARIAN_TIMEOUT_RANGE,
    'must be a whole number of seconds'
  ),
  'memory.librarianTokenVariable': environmentVariable,
  'tasks.enabled': offUnlessTrue,
  'github.enabled': offUnlessTrue,
  'notifications.agentSounds': flag,
  'notifications.completedSound': agentSound,
  'notifications.needsInputSound': agentSound,
  'notifications.failedSound': agentSound,
  'app.fontFamily': fontFamily,
  'app.fontSize': fontSize,
  'terminal.fontFamily': fontFamily,
  'terminal.fontSize': fontSize,
  'terminal.lineHeight': lineHeight,
  'terminal.gpuAcceleration': flag,
  'terminal.trimLeadingWhitespaceOnCopy': flag,
  'editor.fontFamily': fontFamily,
  'editor.fontSize': fontSize,
  'editor.lineHeight': lineHeight,
  'editor.gitBlame': flag,
  'languageServers.php.server': oneOf(PHP_SERVERS.map(({ value }) => value)),
  'workbench.iconTheme': oneOf(ICON_THEMES),
  'workbench.colorTheme': oneOf(ids(APP_THEMES)),
  'editor.colorTheme': oneOf(ids(EDITOR_THEMES), LIGHT_THEME_ALIAS),
  'terminal.colorTheme': oneOf(ids(TERMINAL_THEMES), LIGHT_THEME_ALIAS)
}

/** Settings that no longer exist, left alone in older files: change markers now follow the pull request. */
const RETIRED_SETTINGS = new Set(['editor.changeMarkers'])

export const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(CHECKS, key)

/** `CloseBraceExpected` → `close brace expected`. */
export function describeParseError(error: ParseError): string {
  return printParseErrorCode(error.error)
    .replaceAll(/(?<=[a-z])(?=[A-Z])/g, ' ')
    .toLowerCase()
}

export function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length
}

/** Keys the file sets more than once; JSON uses the last, but an edit would only change the first. */
function duplicateKeys(text: string): string[] {
  const keys = (parseTree(text, [], { allowTrailingComma: true })?.children ?? []).flatMap(
    (property) => {
      const key: unknown = property.children?.[0]?.value
      return typeof key === 'string' ? [key] : []
    }
  )
  return [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))]
}

function applySetting<K extends SettingKey>(
  values: Pick<Settings, K>,
  key: K,
  raw: unknown,
  lastGood: Pick<Settings, K>,
  problems: string[]
): boolean {
  const checked = CHECKS[key](raw)
  // A bad value keeps what was in effect, so a half-typed edit doesn't reset the app.
  values[key] = 'value' in checked ? checked.value : lastGood[key]
  if (checked.problem) problems.push(`"${key}" ${checked.problem}.`)
  return 'value' in checked
}

/**
 * Reads settings.json contents (JSON with comments and trailing commas, like VS Code). Missing keys
 * use defaults; bad values and an unreadable file keep `lastGood`.
 */
export function parseSettings(text: string, lastGood: Settings): ParsedSettings {
  if (text.trim() === '') {
    return {
      values: { ...DEFAULT_SETTINGS },
      customized: [],
      editable: true,
      problems: [],
      unusableProfiles: []
    }
  }
  // An unreadable file may hold profiles: the ones in force could be the defaults, not the user's.
  const unchanged = {
    values: lastGood,
    customized: [],
    editable: false,
    unusableProfiles: [...PROFILE_KEYS]
  }
  const errors: ParseError[] = []
  const data: unknown = parse(text, errors, { allowTrailingComma: true })
  const [error] = errors
  if (error) {
    return {
      ...unchanged,
      problems: [
        `settings.json is not valid JSON (line ${lineOf(text, error.offset)}: ${describeParseError(error)}); keeping the previous settings.`
      ]
    }
  }
  if (!isPlainObject(data)) {
    return {
      ...unchanged,
      problems: ['settings.json must be a JSON object; keeping the previous settings.']
    }
  }
  const values: Settings = { ...DEFAULT_SETTINGS }
  const customized: SettingKey[] = []
  const problems: string[] = []
  const unusableProfiles: AgentProfileKey[] = []
  for (const [key, raw] of Object.entries(data)) {
    if (isSettingKey(key)) {
      const usable = applySetting(values, key, raw, lastGood, problems)
      const profile = PROFILE_KEYS.find((each) => each === key)
      if (!usable && profile) unusableProfiles.push(profile)
      if (!usable && key === 'agents.sandboxes') unusableProfiles.push(key)
      customized.push(key)
    } else if (!RETIRED_SETTINGS.has(key)) {
      problems.push(`Unknown setting "${key}".`)
    }
  }
  const duplicates = duplicateKeys(text)
  for (const key of duplicates) {
    problems.push(`"${key}" is set more than once; the last one is used. Remove the others.`)
  }
  return { values, customized, editable: duplicates.length === 0, problems, unusableProfiles }
}

const CHAT_CHOICE_KEYS = Object.values(CHAT_CHOICES).flatMap(({ model, effort }) => [model, effort])

/**
 * The settings as windows get them: a chat model or effort shaped like a credential is masked. The
 * file and main keep it, so Brief me still refuses it instead of running on another.
 */
export function windowSettings(values: Settings): Settings {
  const shown = { ...values }
  for (const key of CHAT_CHOICE_KEYS) if (!credentialFree(shown[key])) shown[key] = HIDDEN_CHOICE
  return shown
}

/**
 * A value to save: checked like the file's, clamped sizes accepted, anything else refused, as is a
 * chat model or effort shaped like a credential, which is not quoted.
 */
export function checkSettingValue<K extends SettingKey>(key: K, raw: unknown): Settings[K] {
  const checked = CHECKS[key](raw)
  if (!('value' in checked)) throw new Error(`"${key}" ${checked.problem}.`)
  if (
    CHAT_CHOICE_KEYS.some((each) => each === key) &&
    typeof checked.value === 'string' &&
    !credentialFree(checked.value)
  )
    throw new Error(`"${key}" looks like a credential, so it wasn't saved.`)
  return checked.value
}

/** Whether the setting could be saved with this value. */
export const settingAccepts = (key: SettingKey, raw: unknown): boolean =>
  'value' in CHECKS[key](raw)

/** A profile is written without an empty env, as users write it by hand. */
function stored(value: Settings[SettingKey]): Settings[SettingKey] | Omit<AgentProfile, 'env'> {
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value.env).length)
    return value
  return { executable: value.executable, args: value.args }
}

function matchesDefault(value: Settings[SettingKey], fallback: Settings[SettingKey]): boolean {
  if (typeof value !== 'object' || typeof fallback !== 'object') return value === fallback
  if (Array.isArray(value) || Array.isArray(fallback))
    return Array.isArray(value) && Array.isArray(fallback) && !value.length && !fallback.length
  return (
    value.executable === fallback.executable &&
    value.args.length === fallback.args.length &&
    value.args.every((arg, index) => arg === fallback.args[index]) &&
    Object.keys(value.env).length === Object.keys(fallback.env).length &&
    Object.entries(value.env).every(([name, text]) => fallback.env[name] === text)
  )
}

/**
 * settings.json contents with one setting changed, keeping the user's comments and layout. A
 * default value is removed instead, so the file holds only what the user changed.
 */
export function withSetting<K extends SettingKey>(
  text: string,
  key: K,
  value: Settings[K] | null
): string {
  const kept =
    value === null || matchesDefault(value, DEFAULT_SETTINGS[key]) ? undefined : stored(value)
  const base = text.trim() === '' ? '{}\n' : text
  const edits = modify(base, [key], kept, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' }
  })
  return applyEdits(base, edits)
}
