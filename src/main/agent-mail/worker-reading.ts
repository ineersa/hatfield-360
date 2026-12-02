import { createHash } from 'node:crypto'
import type { WorkerRead } from './agent-mail-protocol'

export function readPage(
  view: WorkerRead['view'],
  content: string,
  cursor: string | undefined,
  limit: number,
  totalLength = Array.from(content).length
): WorkerRead | null {
  const digest = createHash('sha256').update(content).digest('hex').slice(0, 16)
  let offset = 0
  if (cursor !== undefined) {
    const match = /^([a-f0-9]{16}):(\d+)$/.exec(cursor)
    if (!match || match[1] !== digest) return null
    offset = Number(match[2])
  }
  const characters = Array.from(content)
  if (!Number.isSafeInteger(offset) || offset > characters.length) return null
  const end = Math.min(offset + limit, characters.length)
  return {
    view,
    content: characters.slice(offset, end).join(''),
    totalLength,
    nextCursor: end < characters.length ? `${digest}:${end}` : null,
    incomplete: end < totalLength
  }
}
