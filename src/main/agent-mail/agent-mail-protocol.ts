/** Wire format between the app's mail server and an agent's channel process: one JSON object per line. */

export const MAIL_MAX_FRAME_BYTES = 64 * 1024
export const MAIL_MAX_TEXT_LENGTH = 16_000
/** Mail nobody has taken by then goes back to its sender as a notice. */
export const MAIL_UNREAD_TTL_MS = 60 * 60 * 1000
/** The sender shown on notices the app itself sends. */
export const MAIL_APP_SENDER = 'hatfield-360'
/** How a worker addresses its lead, whatever the lead's current name. */
export const MAIL_LEAD_ADDRESS = 'lead'

export type MailProvider = 'hatfield' | 'claude' | 'agy'

/** Model and effort explicitly passed to start_worker or resume_worker; null member means none requested. */
export type MailWorkerRequested = {
  model: string | null
  reasoning: string | null
}

export type MailAgent = {
  name: string
  provider: MailProvider | null
  project: string | null
  cwd: string
  title: string | null
  state: 'starting' | 'unknown' | 'working' | 'idle' | 'needs-input'
  /** Whether a channel is connected, so mail reaches it now rather than when it connects. */
  receiving: boolean
  you: boolean
  /** Whether another peer started this one. */
  worker: boolean
  /** A worker's lead by its current name; null when its lead isn't open, or for a peer that isn't a worker. */
  lead: string | null
  /** Whether this is one of the caller's own workers. */
  yours: boolean
}

/** A closed worker its lead can resume. */
export type MailClosedWorker = { name: string; provider: MailProvider; folder: string }

/** A saved conversation in a folder start_worker accepts, which it can open as a worker. */
export type MailRecentSession = {
  session: string
  provider: MailProvider
  folder: string
  title: string | null
  /** ISO 8601. */
  lastActivity: string
}

export type MailMessage = {
  id: string
  from: string
  text: string
  replyTo: string | null
  sentAt: number
  /** Set on mail between two workers: its recipient, and the lead it is copied to. */
  to?: string
  cc?: string
}

type MailShow = 'open' | 'closed' | 'all' | 'recent'

export type WorkerRead = {
  view: 'status' | 'reply' | 'transcript'
  content: string
  nextCursor: string | null
  totalLength: number | null
  incomplete: boolean
}

export type MailRequest =
  /** `receive: false` connects only to list and send: the launch's receiver and queue stay as they are. */
  | { type: 'hello'; launchId: string; token: string; receive?: false }
  | { type: 'agents'; id: number; show?: MailShow }
  | { type: 'send'; id: number; to: string; text: string; replyTo?: string }
  | {
      type: 'start'
      id: number
      provider: string
      folder: string
      prompt: string
      /** The provider session ID of a saved conversation to open as the worker. */
      session?: string
      model?: string
      reasoning?: string
    }
  | {
      type: 'resume'
      id: number
      name: string
      prompt?: string
      model?: string
      reasoning?: string
    }
  | { type: 'stop'; id: number; name: string }
  | { type: 'close'; id: number; name: string }
  | {
      type: 'read'
      id: number
      name: string
      view?: WorkerRead['view']
      cursor?: string
      limit?: number
      includeToolOutput?: boolean
    }

export type MailError =
  | 'invalid'
  | 'unknown-recipient'
  | 'self'
  | 'mailbox-full'
  | 'rate-limited'
  | 'lead-closed'
  | 'not-a-lead'
  | 'ownership-conflict'
  | 'workers-off'
  | 'cap-reached'
  | 'no-session'
  | 'unknown-provider'
  | 'provider-off'
  | 'unknown-folder'
  | 'unknown-worker'
  | 'not-your-worker'
  | 'not-working'
  | 'pinned'
  | 'launch-failed'
  | 'unknown-session'
  | 'session-elsewhere'
  | 'session-open'
  | 'session-closed-worker'
  | 'session-other-lead'

export type MailReply =
  | { type: 'hello'; ok: true; name: string; worker: boolean }
  | { type: 'hello'; ok: false; error: 'unauthorized' | 'invalid' }
  | {
      type: 'result'
      id: number
      ok: true
      agents: MailAgent[]
      closed?: MailClosedWorker[]
      folders?: string[]
      recent?: MailRecentSession[]
    }
  | { type: 'result'; id: number; ok: true; messageId: string; delivered: boolean }
  /** Start, resume, stop and close answer with the worker's name; start and resume also report provider and requested settings. */
  | {
      type: 'result'
      id: number
      ok: true
      worker: string
      provider?: MailProvider
      requested?: MailWorkerRequested | null
    }
  | { type: 'result'; id: number; ok: true; worker: string; reading: WorkerRead }
  | { type: 'result'; id: number; ok: false; error: MailError }
  | { type: 'mail'; message: MailMessage }

const MAIL_ERRORS: readonly unknown[] = [
  'invalid',
  'unknown-recipient',
  'self',
  'mailbox-full',
  'rate-limited',
  'lead-closed',
  'not-a-lead',
  'ownership-conflict',
  'workers-off',
  'cap-reached',
  'no-session',
  'unknown-provider',
  'provider-off',
  'unknown-folder',
  'unknown-worker',
  'not-your-worker',
  'not-working',
  'pinned',
  'launch-failed',
  'unknown-session',
  'session-elsewhere',
  'session-open',
  'session-closed-worker',
  'session-other-lead'
] satisfies MailError[]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isPrompt = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAIL_MAX_TEXT_LENGTH
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= 256
// Model and reasoning become command-line arguments, so they stay plain identifiers that can't read as an option.
export const isLaunchOption = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/.test(value)

const hasOnly = (input: Record<string, unknown>, keys: string[]) =>
  Object.keys(input).every((key) => keys.includes(key))

const optional = (
  input: Record<string, unknown>,
  key: string,
  valid: (value: unknown) => boolean
): boolean => input[key] === undefined || valid(input[key])

function launchOptions(input: Record<string, unknown>): { model?: string; reasoning?: string } {
  return {
    ...(isLaunchOption(input.model) ? { model: input.model } : {}),
    ...(isLaunchOption(input.reasoning) ? { reasoning: input.reasoning } : {})
  }
}

/** A request from an agent, or null when it isn't one; the channel process is not trusted. */
export function parseMailRequest(input: unknown): MailRequest | null {
  if (!isRecord(input)) return null
  if (input.type === 'hello')
    return typeof input.launchId === 'string' &&
      typeof input.token === 'string' &&
      (input.receive === undefined || typeof input.receive === 'boolean')
      ? {
          type: 'hello',
          launchId: input.launchId,
          token: input.token,
          ...(input.receive === false ? { receive: false as const } : {})
        }
      : null
  if (typeof input.id !== 'number' || !Number.isSafeInteger(input.id)) return null
  const { id } = input
  switch (input.type) {
    case 'read': {
      if (
        !hasOnly(input, ['type', 'id', 'name', 'view', 'cursor', 'limit', 'includeToolOutput']) ||
        !isName(input.name) ||
        !optional(
          input,
          'view',
          (value) => value === 'status' || value === 'reply' || value === 'transcript'
        ) ||
        !optional(input, 'cursor', (value) => typeof value === 'string' && value.length <= 512) ||
        !optional(
          input,
          'limit',
          (value) =>
            typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 4000
        ) ||
        !optional(input, 'includeToolOutput', (value) => typeof value === 'boolean')
      )
        return null
      return {
        type: 'read',
        id,
        name: input.name,
        ...(input.view === 'status' || input.view === 'reply' || input.view === 'transcript'
          ? { view: input.view }
          : {}),
        ...(typeof input.cursor === 'string' ? { cursor: input.cursor } : {}),
        ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
        ...(typeof input.includeToolOutput === 'boolean'
          ? { includeToolOutput: input.includeToolOutput }
          : {})
      }
    }
    case 'agents': {
      const { show } = input
      if (show === undefined) return { type: 'agents', id }
      return show === 'open' || show === 'closed' || show === 'all' || show === 'recent'
        ? { type: 'agents', id, show }
        : null
    }
    case 'send':
      if (
        typeof input.to !== 'string' ||
        !isPrompt(input.text) ||
        (input.replyTo !== undefined && typeof input.replyTo !== 'string')
      )
        return null
      return {
        type: 'send',
        id,
        to: input.to,
        text: input.text,
        ...(typeof input.replyTo === 'string' ? { replyTo: input.replyTo } : {})
      }
    case 'start':
      if (
        !hasOnly(input, [
          'type',
          'id',
          'provider',
          'folder',
          'prompt',
          'session',
          'model',
          'reasoning'
        ]) ||
        !isName(input.provider) ||
        !isName(input.folder) ||
        !isPrompt(input.prompt) ||
        !optional(input, 'session', isName) ||
        !optional(input, 'model', isLaunchOption) ||
        !optional(input, 'reasoning', isLaunchOption)
      )
        return null
      return {
        type: 'start',
        id,
        provider: input.provider,
        folder: input.folder,
        prompt: input.prompt,
        ...(isName(input.session) ? { session: input.session.trim() } : {}),
        ...launchOptions(input)
      }
    case 'resume':
      if (
        !hasOnly(input, ['type', 'id', 'name', 'prompt', 'model', 'reasoning']) ||
        !isName(input.name) ||
        !optional(input, 'prompt', isPrompt) ||
        !optional(input, 'model', isLaunchOption) ||
        !optional(input, 'reasoning', isLaunchOption)
      )
        return null
      return {
        type: 'resume',
        id,
        name: input.name,
        ...(isPrompt(input.prompt) ? { prompt: input.prompt } : {}),
        ...launchOptions(input)
      }
    case 'stop':
    case 'close':
      return hasOnly(input, ['type', 'id', 'name']) && isName(input.name)
        ? { type: input.type, id, name: input.name }
        : null
    default:
      return null
  }
}

export const MAIL_PROVIDERS: readonly MailProvider[] = ['claude', 'hatfield', 'agy']
export const isProvider = (value: unknown): value is MailProvider =>
  MAIL_PROVIDERS.some((provider) => provider === value)

const isMessage = (value: unknown): value is MailMessage =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.from === 'string' &&
  typeof value.text === 'string' &&
  (value.replyTo === null || typeof value.replyTo === 'string') &&
  typeof value.sentAt === 'number' &&
  optional(value, 'to', (to) => typeof to === 'string') &&
  optional(value, 'cc', (cc) => typeof cc === 'string')

const AGENT_STATES: readonly unknown[] = ['starting', 'unknown', 'working', 'idle', 'needs-input']
const isAgent = (value: unknown): value is MailAgent =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  (value.provider === null || isProvider(value.provider)) &&
  (value.project === null || typeof value.project === 'string') &&
  typeof value.cwd === 'string' &&
  (value.title === null || typeof value.title === 'string') &&
  AGENT_STATES.includes(value.state) &&
  typeof value.receiving === 'boolean' &&
  typeof value.you === 'boolean' &&
  typeof value.worker === 'boolean' &&
  (value.lead === null || typeof value.lead === 'string') &&
  typeof value.yours === 'boolean'

const isClosedWorker = (value: unknown): value is MailClosedWorker =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  isProvider(value.provider) &&
  typeof value.folder === 'string'

const isRecentSession = (value: unknown): value is MailRecentSession =>
  isRecord(value) &&
  typeof value.session === 'string' &&
  isProvider(value.provider) &&
  typeof value.folder === 'string' &&
  (value.title === null || typeof value.title === 'string') &&
  typeof value.lastActivity === 'string'

const isRequested = (value: unknown): value is MailWorkerRequested | null =>
  value === null ||
  (isRecord(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, 'model') &&
    Object.hasOwn(value, 'reasoning') &&
    (value.model === null || isLaunchOption(value.model)) &&
    (value.reasoning === null || isLaunchOption(value.reasoning)))

const isError = (value: unknown): value is MailError => MAIL_ERRORS.includes(value)

const isListOf = <T>(value: unknown, valid: (entry: unknown) => entry is T): value is T[] =>
  Array.isArray(value) && value.every(valid)

/** A reply from the app's mail server, or null when the line isn't one. */
export function parseMailReply(input: unknown): MailReply | null {
  if (!isRecord(input)) return null
  if (input.type === 'hello') {
    if (input.ok === true && typeof input.name === 'string' && typeof input.worker === 'boolean')
      return { type: 'hello', ok: true, name: input.name, worker: input.worker }
    return input.ok === false && (input.error === 'unauthorized' || input.error === 'invalid')
      ? { type: 'hello', ok: false, error: input.error }
      : null
  }
  if (input.type === 'mail')
    return isMessage(input.message) ? { type: 'mail', message: input.message } : null
  if (input.type !== 'result' || typeof input.id !== 'number') return null
  const { id } = input
  if (input.ok === false)
    return isError(input.error) ? { type: 'result', id, ok: false, error: input.error } : null
  if (input.ok !== true) return null
  const { agents, closed, folders, recent } = input
  if (agents !== undefined) {
    if (
      !isListOf(agents, isAgent) ||
      (closed !== undefined && !isListOf(closed, isClosedWorker)) ||
      (folders !== undefined &&
        !isListOf(folders, (folder): folder is string => typeof folder === 'string')) ||
      (recent !== undefined && !isListOf(recent, isRecentSession))
    )
      return null
    return {
      type: 'result',
      id,
      ok: true,
      agents,
      ...(closed === undefined ? {} : { closed }),
      ...(folders === undefined ? {} : { folders }),
      ...(recent === undefined ? {} : { recent })
    }
  }
  if (typeof input.worker === 'string' && input.reading !== undefined) {
    const value = input.reading
    if (
      !isRecord(value) ||
      (value.view !== 'status' && value.view !== 'reply' && value.view !== 'transcript') ||
      typeof value.content !== 'string' ||
      (value.nextCursor !== null && typeof value.nextCursor !== 'string') ||
      (value.totalLength !== null &&
        (typeof value.totalLength !== 'number' ||
          !Number.isSafeInteger(value.totalLength) ||
          value.totalLength < 0)) ||
      typeof value.incomplete !== 'boolean'
    )
      return null
    return {
      type: 'result',
      id,
      ok: true,
      worker: input.worker,
      reading: {
        view: value.view,
        content: value.content,
        nextCursor: value.nextCursor,
        totalLength: value.totalLength,
        incomplete: value.incomplete
      }
    }
  }
  if (typeof input.worker === 'string') {
    if (
      (input.provider !== undefined && !isProvider(input.provider)) ||
      (input.requested !== undefined && !isRequested(input.requested))
    )
      return null
    return {
      type: 'result',
      id,
      ok: true,
      worker: input.worker,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      ...(input.requested === undefined ? {} : { requested: input.requested })
    }
  }
  return typeof input.messageId === 'string' && typeof input.delivered === 'boolean'
    ? { type: 'result', id, ok: true, messageId: input.messageId, delivered: input.delivered }
    : null
}
