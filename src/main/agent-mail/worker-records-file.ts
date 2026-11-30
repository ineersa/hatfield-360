import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '../files/atomic-write'
import { isPlainObject } from '../../shared/plain-object'
import type { WorkerRecord } from './worker-host'

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 4096

function record(value: unknown): WorkerRecord | undefined {
  if (!isPlainObject(value)) return undefined
  const { lead, name, provider, sessionId, folder, path, model, reasoning } = value
  if (provider !== 'claude' && provider !== 'hatfield') return undefined
  return text(lead) && text(name) && text(sessionId) && text(folder) && text(path)
    ? {
        lead,
        name,
        provider,
        sessionId,
        folder,
        path,
        ...(text(model) ? { model } : {}),
        ...(text(reasoning) ? { reasoning } : {})
      }
    : undefined
}

/** The closed workers kept in a JSON file; a missing or unreadable file holds none. */
export function workerRecordsFile(path: () => string): {
  load: () => Promise<WorkerRecord[]>
  save: (records: WorkerRecord[]) => Promise<void>
} {
  return {
    load: async () => {
      const saved: unknown = await readFile(path(), 'utf8').then(
        (contents) => {
          try {
            return JSON.parse(contents) as unknown
          } catch {
            return undefined
          }
        },
        () => undefined
      )
      return Array.isArray(saved) ? saved.flatMap((entry) => record(entry) ?? []) : []
    },
    save: (records) => writeFileAtomic(path(), `${JSON.stringify(records, null, 2)}\n`)
  }
}
