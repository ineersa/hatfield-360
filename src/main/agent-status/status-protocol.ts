import type { AgentSchedule } from '../../shared/agent-api'

type Validator = (value: unknown) => boolean

type Validated<T> = {
  [K in keyof T]: T[K] extends ((value: unknown) => value is infer V) ? V : never
}

const sequence = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value)
const text =
  (limit: number) =>
  (value: unknown): value is string =>
    typeof value === 'string' && !/\p{Surrogate}/u.test(value) && Array.from(value).length <= limit
const nonEmptyText =
  (limit: number) =>
  (value: unknown): value is string =>
    text(limit)(value) && Array.from(value).length >= 1
const oneOf =
  <const T extends string>(...values: T[]) =>
  (value: unknown): value is T =>
    values.some((candidate) => candidate === value)
function shape<T extends Record<string, Validator>>(fields: T) {
  return (value: unknown): value is Validated<T> =>
    record(value) &&
    Object.keys(value).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([key, validate]) => Object.hasOwn(value, key) && validate(value[key])
    )
}
const nullable =
  <T>(validate: (value: unknown) => value is T) =>
  (value: unknown): value is T | null =>
    value === null || validate(value)
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1024
const provider = oneOf('hatfield', 'claude', 'agy')
const turnStatus = oneOf('working', 'completed', 'failed', 'cancelled', 'unknown')
const trigger = oneOf('user', 'schedule')
type Turn = {
  id: string
  status: 'working' | 'completed' | 'failed' | 'cancelled' | 'unknown'
  trigger?: 'user' | 'schedule'
  response?: string
}
const turnOptional: Record<string, Validator> = { trigger, response: text(2000) }
const turn = (value: unknown): value is Turn =>
  record(value) &&
  (!Object.hasOwn(value, 'response') || value.status === 'completed') &&
  shape({
    id,
    status: turnStatus,
    ...Object.fromEntries(Object.entries(turnOptional).filter(([key]) => Object.hasOwn(value, key)))
  })(value)
const epochMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
type Schedule = AgentSchedule & { id: string }
const schedule = shape({
  id,
  label: text(64),
  recurring: (value: unknown): value is boolean => typeof value === 'boolean',
  nextRunAt: nullable(epochMs)
})
const schedules = (value: unknown): value is Schedule[] =>
  Array.isArray(value) &&
  value.length <= 16 &&
  value.every((entry) => schedule(entry)) &&
  new Set(value.map((entry: Schedule) => entry.id)).size === value.length
const snapshotFields = {
  provider,
  turn: nullable(turn),
  attention: nullable(shape({ id, reason: oneOf('permission', 'question', 'external-input') })),
  activeSubagents: nullable(count),
  backgroundScripts: nullable(count),
  tool: nullable(text(128))
}
const context = shape({ usedTokens: epochMs, windowTokens: nullable(sequence) })
export type SessionContext = { usedTokens: number; windowTokens: number | null }
type SnapshotDetails = {
  context?: SessionContext | null
  model?: string | null
  reasoning?: string | null
}
export type SessionTelemetry = Validated<typeof snapshotFields> &
  SnapshotDetails & { schedules: Schedule[] | null }
const boolean = (value: unknown): value is boolean => typeof value === 'boolean'
const boundedShape = shape({ text: text(4000), totalLength: epochMs, truncated: boolean })
const boundedText = (
  value: unknown
): value is Validated<{
  text: ReturnType<typeof text>
  totalLength: typeof epochMs
  truncated: typeof boolean
}> =>
  boundedShape(value) &&
  value.totalLength >= Array.from(value.text).length &&
  value.truncated === value.totalLength > Array.from(value.text).length
export type BoundedText = { text: string; totalLength: number; truncated: boolean }
const reportedEvent = oneOf(
  'turn.ended',
  'input.requested',
  'input.resolved',
  'prompt.submitted',
  'session.ended',
  'session.transcript'
)
const capabilities = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 6 && value.every(reportedEvent)
const events = {
  'session.snapshot': snapshotFields,
  'session.ended': {},
  'worker.capabilities': { events: capabilities },
  'turn.ended': {
    turnId: id,
    reason: oneOf('completed', 'failed', 'cancelled'),
    pendingWork: nullable(boolean),
    response: nullable(boundedText),
    cancelledBy: nullable(oneOf('user', 'lead', 'app')),
    error: nullable(boundedText)
  },
  'input.requested': {
    requestId: id,
    inputType: oneOf('permission', 'question', 'external-input'),
    tool: nullable(text(128)),
    prompt: nullable(boundedText)
  },
  'input.resolved': { requestId: id },
  'prompt.submitted': { text: boundedText, origin: oneOf('user', 'unknown') },
  'session.transcript': { path: text(4096) },
  notification: { title: text(200), body: text(2000) }
}
const envelope = {
  launchId: id,
  token: id,
  eventId: id,
  sequence,
  sessionId: id,
  sessionEpoch: sequence
}
type Kind = keyof typeof events
type Envelope = Validated<typeof envelope> & { version: 1; at?: string }
type Request = {
  [K in Kind]: Envelope & { kind: K } & Validated<(typeof events)[K]> &
    (K extends 'session.snapshot'
      ? SnapshotDetails & { title?: string | null; schedules?: Schedule[] | null }
      : K extends 'session.ended'
        ? { reason?: string | null; error?: BoundedText | null }
        : unknown)
}[Kind]
export type StatusEvent = { [K in Kind]: Omit<Extract<Request, { kind: K }>, 'token'> }[Kind]
const bootstrapToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
const kernelNumber = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)

export function parseRegistration(value: Record<string, unknown>) {
  const { bootstrapToken: token, instanceId, provider: providerId, owner } = value
  if (
    Object.keys(value).length !== 6 ||
    !bootstrapToken(token) ||
    !uuid(instanceId) ||
    !provider(providerId) ||
    !record(owner) ||
    Object.keys(owner).length !== 3 ||
    !sequence(owner.pid) ||
    owner.pid > 0x7fffffff ||
    !kernelNumber(owner.pidNamespace) ||
    !kernelNumber(owner.startTicks)
  )
    return undefined
  return {
    token,
    instanceId,
    provider: providerId,
    owner: { pid: owner.pid, pidNamespace: owner.pidNamespace, startTicks: owner.startTicks }
  }
}

export type Registration = NonNullable<ReturnType<typeof parseRegistration>>

export type StatusReply =
  | { ok: true; status: 'accepted' | 'duplicate' | 'stale'; capabilities?: string[] }
  | {
      ok: false
      error: 'invalid' | 'version' | 'unauthorized' | 'conflict' | 'state' | 'limit' | 'unavailable'
    }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function kind(value: unknown): value is Kind {
  return typeof value === 'string' && Object.hasOwn(events, value)
}

export function parseStatusRequest(value: unknown): Request | 'invalid' | 'version' {
  if (!record(value)) return 'invalid'
  if (value.version !== 1) return 'version'
  return validRequest(value) ? value : 'invalid'
}

function validRequest(value: Record<string, unknown>): value is Request {
  if (value.version !== 1 || !kind(value.kind)) return false
  const required: Record<string, Validator> = { ...envelope, ...events[value.kind] }
  const optional: Record<string, Validator> = {
    at: text(64),
    ...(value.kind === 'session.snapshot'
      ? {
          title: nullable(text(1024)),
          schedules: nullable(schedules),
          context: nullable(context),
          model: nullable(text(200)),
          reasoning: nullable(nonEmptyText(64))
        }
      : value.kind === 'session.ended'
        ? { reason: nullable(text(128)), error: nullable(boundedText) }
        : {})
  }
  if (
    !Object.entries(required).every(
      ([key, validate]) => Object.hasOwn(value, key) && validate(value[key])
    )
  )
    return false
  for (const key of Object.keys(value)) {
    if (key === 'version' || key === 'kind' || Object.hasOwn(required, key)) continue
    if (!Object.hasOwn(optional, key) || !optional[key]?.(value[key])) return false
  }
  return (
    sequence(value.sessionEpoch) && sequence(value.sequence) && value.sessionEpoch <= value.sequence
  )
}
