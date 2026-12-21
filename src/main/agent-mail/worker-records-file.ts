import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '../files/atomic-write'
import { isPlainObject } from '../../shared/plain-object'
import { conversationKey } from '../../shared/recent-conversation'
import type { WorkerRecord, WorkerRequestedSettings } from './worker-host'
import { isLaunchOption, isProvider } from './agent-mail-protocol'

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 4096

const requestedOption = (value: unknown): value is string | null =>
  value === null || isLaunchOption(value)

function requestedSettings(value: unknown): WorkerRequestedSettings | undefined {
  if (!isPlainObject(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length !== 2 || !Object.hasOwn(value, 'model') || !Object.hasOwn(value, 'reasoning'))
    return undefined
  return requestedOption(value.model) && requestedOption(value.reasoning)
    ? { model: value.model, reasoning: value.reasoning }
    : undefined
}

function record(value: unknown): WorkerRecord | undefined {
  if (!isPlainObject(value)) return undefined
  const { lead, name, provider, sessionId, folder, path } = value
  if (!isProvider(provider)) return undefined
  if (!(text(lead) && text(name) && text(sessionId) && text(folder) && text(path))) return undefined
  if (!Object.hasOwn(value, 'requested') || value.requested === undefined)
    return { lead, name, provider, sessionId, folder, path }
  const requested = requestedSettings(value.requested)
  return requested ? { lead, name, provider, sessionId, folder, path, requested } : undefined
}

/** Worker relations survive an abrupt exit; unreadable state must never be overwritten. */
export function workerRecordsFile(path: () => string): {
  load: () => Promise<WorkerRecord[]>
  save: (records: WorkerRecord[]) => Promise<void>
} {
  let writable = true
  return {
    load: async () => {
      try {
        const contents = await readFile(path(), 'utf8').catch((error: unknown) => {
          if (isPlainObject(error) && error.code === 'ENOENT') return '[]'
          throw error
        })
        const saved: unknown = JSON.parse(contents)
        if (!Array.isArray(saved)) throw new Error('Invalid worker records file.')
        const records = saved.map((entry: unknown) => record(entry))
        if (records.some((entry) => entry === undefined))
          throw new Error('Invalid worker record; no relations restored.')
        const valid = records.filter((entry): entry is WorkerRecord => entry !== undefined)
        const names = new Set<string>()
        const conversations = new Set<string | null>()
        for (const entry of valid) {
          const key = conversationKey({
            provider: entry.provider,
            providerSessionId: entry.sessionId,
            cwd: entry.path
          })
          if (names.has(entry.name) || conversations.has(key))
            throw new Error('Ambiguous worker records; no relations restored.')
          names.add(entry.name)
          conversations.add(key)
        }
        return valid
      } catch (error) {
        writable = false
        throw error
      }
    },
    save: (records) =>
      writable
        ? writeFileAtomic(path(), `${JSON.stringify(records.map(record), null, 2)}\n`)
        : Promise.reject(new Error('Worker records are unreadable; refusing to overwrite them.'))
  }
}
