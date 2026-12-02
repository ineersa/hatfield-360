import { createHash } from 'node:crypto'
import type { WorkerRead } from './agent-mail-protocol'

export function scalarLength(text: string): number {
  let length = 0
  for (let offset = 0; offset < text.length; length++)
    offset += (text.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1
  return length
}

/** Cursor offsets are UTF-16 boundaries; page limits count Unicode scalar values. */
export function scalarSlice(
  content: string,
  offset: number,
  limit: number
): { text: string; end: number; count: number } | null {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > content.length ||
    (offset > 0 && /[\uDC00-\uDFFF]/.test(content.charAt(offset)))
  )
    return null
  let end = offset
  let count = 0
  while (end < content.length && count < limit) {
    end += (content.codePointAt(end) ?? 0) > 0xffff ? 2 : 1
    count++
  }
  return { text: content.slice(offset, end), end, count }
}

export function readPage(
  view: WorkerRead['view'],
  content: string,
  cursor: string | undefined,
  limit: number,
  totalLength: number | null = scalarLength(content),
  identity = ''
): WorkerRead | null {
  const digest = createHash('sha256')
    .update(identity)
    .update('\0')
    .update(content)
    .digest('hex')
    .slice(0, 16)
  let offset = 0
  if (cursor !== undefined) {
    const match = /^r:([a-f0-9]{16}):(\d+)$/.exec(cursor)
    if (!match || match[1] !== digest) return null
    offset = Number(match[2])
  }
  const page = scalarSlice(content, offset, limit)
  if (!page) return null
  return {
    view,
    content: page.text,
    totalLength,
    nextCursor: page.end < content.length ? `r:${digest}:${page.end}` : null,
    incomplete:
      page.end < content.length || totalLength === null || scalarLength(content) < totalLength
  }
}
