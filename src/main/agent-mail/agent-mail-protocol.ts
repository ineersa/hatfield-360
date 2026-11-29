/** Wire format between the app's mail server and an agent's channel process: one JSON object per line. */

export const MAIL_MAX_FRAME_BYTES = 64 * 1024
export const MAIL_MAX_TEXT_LENGTH = 16_000
/** Mail nobody has taken by then goes back to its sender as a notice. */
export const MAIL_UNREAD_TTL_MS = 60 * 60 * 1000
/** The sender shown on notices the app itself sends. */
export const MAIL_APP_SENDER = 'hatfield-360'

export type MailAgent = {
  name: string
  provider: 'hatfield' | 'claude' | null
  project: string | null
  cwd: string
  title: string | null
  state: 'starting' | 'working' | 'idle' | 'needs-input'
  /** Whether a channel is connected, so mail reaches it now rather than when it connects. */
  receiving: boolean
  you: boolean
}

export type MailMessage = {
  id: string
  from: string
  text: string
  replyTo: string | null
  sentAt: number
}

export type MailRequest =
  /** `receive: false` connects only to list and send: the launch's receiver and queue stay as they are. */
  | { type: 'hello'; launchId: string; token: string; receive?: false }
  | { type: 'agents'; id: number }
  | { type: 'send'; id: number; to: string; text: string; replyTo?: string }

export type MailReply =
  | { type: 'hello'; ok: true; name: string }
  | { type: 'hello'; ok: false; error: 'unauthorized' | 'invalid' }
  | { type: 'result'; id: number; ok: true; agents: MailAgent[] }
  | { type: 'result'; id: number; ok: true; messageId: string; delivered: boolean }
  | {
      type: 'result'
      id: number
      ok: false
      error: 'invalid' | 'unknown-recipient' | 'self' | 'mailbox-full'
    }
  | { type: 'mail'; message: MailMessage }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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
  if (input.type === 'agents') return { type: 'agents', id: input.id }
  if (
    input.type !== 'send' ||
    typeof input.to !== 'string' ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    input.text.length > MAIL_MAX_TEXT_LENGTH ||
    (input.replyTo !== undefined && typeof input.replyTo !== 'string')
  )
    return null
  return {
    type: 'send',
    id: input.id,
    to: input.to,
    text: input.text,
    ...(typeof input.replyTo === 'string' ? { replyTo: input.replyTo } : {})
  }
}

const isMessage = (value: unknown): value is MailMessage =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.from === 'string' &&
  typeof value.text === 'string' &&
  (value.replyTo === null || typeof value.replyTo === 'string') &&
  typeof value.sentAt === 'number'

const AGENT_STATES: readonly unknown[] = ['starting', 'working', 'idle', 'needs-input']
const isAgent = (value: unknown): value is MailAgent =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  (value.provider === null || value.provider === 'hatfield' || value.provider === 'claude') &&
  (value.project === null || typeof value.project === 'string') &&
  typeof value.cwd === 'string' &&
  (value.title === null || typeof value.title === 'string') &&
  AGENT_STATES.includes(value.state) &&
  typeof value.receiving === 'boolean' &&
  typeof value.you === 'boolean'

/** A reply from the app's mail server, or null when the line isn't one. */
export function parseMailReply(input: unknown): MailReply | null {
  if (!isRecord(input)) return null
  if (input.type === 'hello') {
    if (input.ok === true && typeof input.name === 'string')
      return { type: 'hello', ok: true, name: input.name }
    return input.ok === false && (input.error === 'unauthorized' || input.error === 'invalid')
      ? { type: 'hello', ok: false, error: input.error }
      : null
  }
  if (input.type === 'mail')
    return isMessage(input.message) ? { type: 'mail', message: input.message } : null
  if (input.type !== 'result' || typeof input.id !== 'number') return null
  const { id } = input
  if (input.ok === false) {
    const { error } = input
    return error === 'invalid' ||
      error === 'unknown-recipient' ||
      error === 'self' ||
      error === 'mailbox-full'
      ? { type: 'result', id, ok: false, error }
      : null
  }
  if (input.ok !== true) return null
  if (Array.isArray(input.agents))
    return input.agents.every(isAgent)
      ? { type: 'result', id, ok: true, agents: input.agents }
      : null
  return typeof input.messageId === 'string' && typeof input.delivered === 'boolean'
    ? { type: 'result', id, ok: true, messageId: input.messageId, delivered: input.delivered }
    : null
}
