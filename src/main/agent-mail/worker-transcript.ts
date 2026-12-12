import { open, realpath, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { createHash } from 'node:crypto'
import { TextDecoder } from 'node:util'
import type { MailProvider, WorkerRead } from './agent-mail-protocol'
import { isPlainObject } from '../../shared/plain-object'
import { scalarSlice } from './worker-reading'

type Entry = { role: string; text: string; turn: string | null }
type Source = { file: FileHandle; size: number; generation: string }
const MAX_RECORD_BYTES = 1024 * 1024

function messageText(content: unknown, separator = ''): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isPlainObject)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join(separator)
}

function assistantText(message: unknown): string {
  if (!isPlainObject(message)) return ''
  const content = message.content
  if (!Array.isArray(content)) return messageText(content)
  const native = content.some((part) => {
    if (!isPlainObject(part) || typeof part.text_signature !== 'string') return false
    try {
      const signature: unknown = JSON.parse(part.text_signature)
      return isPlainObject(signature) && signature.type === 'message'
    } catch {
      return false
    }
  })
  return messageText(
    content.filter((part) => !isPlainObject(part) || part.text !== ''),
    native ? '\n\n' : ''
  )
}

function agyEntries(value: Record<string, unknown>, tools: boolean): Entry[] {
  const content = typeof value.content === 'string' ? value.content : ''
  if (value.type === 'USER_INPUT') {
    const text = (
      /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1] ?? content
    ).trim()
    return text ? [{ role: 'user', text, turn: null }] : []
  }
  if (value.type === 'PLANNER_RESPONSE') {
    const result: Entry[] = content ? [{ role: 'assistant', text: content, turn: null }] : []
    if (tools && Array.isArray(value.tool_calls))
      for (const call of value.tool_calls)
        result.push({ role: 'tool', text: JSON.stringify(call), turn: null })
    return result
  }
  return tools && value.type === 'GENERIC' && content
    ? [{ role: 'tool', text: content, turn: null }]
    : []
}

function entries(value: unknown, provider: MailProvider, session: string, tools: boolean): Entry[] {
  if (!isPlainObject(value)) return []
  if (provider === 'agy') return agyEntries(value, tools)
  if (provider === 'claude') {
    if (value.sessionId !== session || !isPlainObject(value.message)) return []
    const message = value.message
    if (message.role !== 'user' && message.role !== 'assistant') return []
    const text = messageText(message.content, '\n')
    const result: Entry[] = text ? [{ role: message.role, text, turn: null }] : []
    if (tools && Array.isArray(message.content))
      for (const block of message.content) {
        if (isPlainObject(block) && (block.type === 'tool_result' || block.type === 'tool_use'))
          result.push({ role: 'tool', text: JSON.stringify(block), turn: null })
      }
    return result
  }
  if (value.run_id !== session || !isPlainObject(value.payload)) return []
  const payload = value.payload
  const turn = typeof value.turn_no === 'number' ? String(value.turn_no) : null
  if (value.type === 'llm_step_completed') {
    const text = assistantText(payload.assistant_message)
    return text ? [{ role: 'assistant', text, turn }] : []
  }
  if (value.type === 'run_started') {
    const inner = isPlainObject(payload.payload) ? payload.payload : payload
    return Array.isArray(inner.messages)
      ? inner.messages
          .filter(isPlainObject)
          .filter((message) => message.role === 'user')
          .map((message) => ({ role: 'user', text: messageText(message.content), turn }))
      : []
  }
  if (
    value.type === 'agent_command_applied' &&
    (payload.kind === 'follow_up' || payload.kind === 'steer')
  ) {
    const text =
      typeof payload.text === 'string' && payload.text !== ''
        ? payload.text
        : isPlainObject(payload.message)
          ? messageText(payload.message.content)
          : ''
    return text ? [{ role: 'user', text, turn }] : []
  }
  if (tools && typeof value.type === 'string' && value.type.startsWith('tool_'))
    return [{ role: 'tool', text: JSON.stringify(payload), turn }]
  return []
}

async function generation(file: FileHandle): Promise<{ size: number; generation: string }> {
  const info = await file.stat()
  if (!info.isFile()) throw new TranscriptFailure('Transcript is not a regular file.')
  return {
    size: info.size,
    generation: createHash('sha256')
      .update(`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`)
      .digest('hex')
      .slice(0, 16)
  }
}

const AGY_SESSION = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/

/** The transcript AGY keeps untruncated beside the one it reports, when there is one. */
async function agyTranscript(resolved: string): Promise<string> {
  if (basename(resolved) !== 'transcript.jsonl') return resolved
  try {
    return await realpath(join(dirname(resolved), 'transcript_full.jsonl'))
  } catch {
    return resolved
  }
}

async function trustedLocation(
  resolved: string,
  provider: MailProvider,
  session: string,
  cwd: string,
  dataDir: string | undefined
): Promise<boolean> {
  if (provider === 'hatfield')
    return (
      relative(await realpath(cwd), resolved) ===
      join('.hatfield', 'sessions', session, 'events.jsonl')
    )
  if (dataDir === undefined)
    throw new TranscriptFailure('Trusted provider data location is unavailable.')
  const inside = relative(await realpath(dataDir), resolved)
  if (provider === 'claude') {
    // Claude names the folder after its working directory, which is the resolved one (macOS /var).
    const resolvedCwd = await realpath(cwd).catch(() => cwd)
    return [cwd, resolvedCwd].some(
      (folder) =>
        inside === join('projects', folder.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`)
    )
  }
  const logs = join('brain', session, '.system_generated', 'logs')
  return (
    AGY_SESSION.test(session) &&
    (inside === join(logs, 'transcript.jsonl') || inside === join(logs, 'transcript_full.jsonl'))
  )
}

async function source(
  path: string,
  provider: MailProvider,
  session: string,
  cwd: string,
  dataDir?: string
): Promise<Source> {
  if (!isAbsolute(path)) throw new TranscriptFailure('Transcript location is not absolute.')
  let resolved = await realpath(path)
  if (provider === 'agy') resolved = await agyTranscript(resolved)
  if (!(await trustedLocation(resolved, provider, session, cwd, dataDir)))
    throw new TranscriptFailure('Transcript location does not match the worker session.')
  const file = await open(
    resolved,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW
  )
  try {
    return { file, ...(await generation(file)) }
  } catch (error) {
    await file.close()
    throw error
  }
}

class TranscriptFailure extends Error {}

class BackwardRecords {
  #chunk: Buffer = Buffer.alloc(0)
  #start = 0
  bytesRead = 0
  constructor(readonly file: FileHandle) {}

  async before(end: number): Promise<{ line: string; start: number; terminated: boolean }> {
    let position = end
    const chunks: Buffer[] = []
    let length = 0
    let terminated = false
    while (position > 0) {
      if (position <= this.#start || position > this.#start + this.#chunk.length) {
        this.#start = Math.max(0, position - 64 * 1024)
        this.#chunk = Buffer.alloc(position - this.#start)
        const result = await this.file.read(this.#chunk, 0, this.#chunk.length, this.#start)
        this.bytesRead += result.bytesRead
        if (result.bytesRead !== this.#chunk.length)
          throw new TranscriptFailure('Transcript changed while reading; restart the page.')
      }
      let last = position - this.#start
      if (position === end && this.#chunk[last - 1] === 10) {
        last--
        terminated = true
      }
      const newline = last === 0 ? -1 : this.#chunk.lastIndexOf(10, last - 1)
      const piece = this.#chunk.subarray(newline < 0 ? 0 : newline + 1, last)
      length += piece.length
      if (length > MAX_RECORD_BYTES)
        throw new TranscriptFailure('Transcript record exceeds the 1 MiB read bound.')
      chunks.unshift(piece)
      if (newline >= 0)
        return {
          line: terminated
            ? new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
            : '',
          start: this.#start + newline + 1,
          terminated
        }
      position = this.#start
    }
    return {
      line: terminated
        ? new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
        : '',
      start: 0,
      terminated
    }
  }
}

function unavailable(view: WorkerRead['view'], error: unknown): WorkerRead {
  return {
    view,
    content:
      error instanceof TranscriptFailure ? error.message : 'Transcript unavailable or malformed.',
    nextCursor: null,
    totalLength: null,
    incomplete: true
  }
}

/** Pages directly backwards through provider bytes; cursors bind file identity and tool-output options. */
export async function readWorkerTranscript(
  path: string,
  provider: MailProvider,
  session: string,
  cwd: string,
  tools: boolean,
  cursor?: string,
  limit = 4000,
  dataDir?: string
): Promise<WorkerRead | null> {
  let opened: Source | undefined
  try {
    opened = await source(path, provider, session, cwd, dataDir)
    const records = new BackwardRecords(opened.file)
    let position = opened.size
    let offset = 0
    if (cursor !== undefined) {
      const match = /^t:([a-f0-9]{16}):([01]):(\d+):(\d+)$/.exec(cursor)
      if (!match || match[1] !== opened.generation || match[2] !== (tools ? '1' : '0')) return null
      position = Number(match[3])
      offset = Number(match[4])
      if (
        !Number.isSafeInteger(position) ||
        position > opened.size ||
        !Number.isSafeInteger(offset)
      )
        return null
    }
    let content = ''
    let remaining = limit
    let unfinishedTail = false
    while (position > 0 && remaining > 0 && records.bytesRead < 4 * 1024 * 1024) {
      const record = await records.before(position)
      if (!record.terminated) unfinishedTail = true
      let rendered = ''
      if (record.terminated && record.line.trim())
        rendered = entries(JSON.parse(record.line) as unknown, provider, session, tools)
          .toReversed()
          .map((entry) => JSON.stringify(entry) + '\n')
          .join('')
      if (!record.terminated && position !== opened.size)
        throw new TranscriptFailure('Malformed transcript boundary.')
      const page = scalarSlice(rendered, offset, remaining)
      if (!page) return null
      content += page.text
      remaining -= page.count
      if (page.end < rendered.length) {
        offset = page.end
        break
      }
      position = record.start
      offset = 0
    }
    if ((await generation(opened.file)).generation !== opened.generation) return null
    return {
      view: 'transcript',
      content,
      totalLength: null,
      incomplete: position > 0 || unfinishedTail,
      nextCursor:
        position > 0 ? `t:${opened.generation}:${tools ? 1 : 0}:${position}:${offset}` : null
    }
  } catch (error) {
    return unavailable('transcript', error)
  } finally {
    await opened?.file.close()
  }
}

/** Hatfield's opening runtime sequence is the persisted turn_advanced sequence; never match a reply by text. */
export async function readHatfieldReply(
  path: string,
  session: string,
  cwd: string,
  turnId: string
): Promise<{ text: string; generation: string } | null> {
  let opened: Source | undefined
  try {
    if (!/^[1-9]\d*$/.test(turnId)) return null
    opened = await source(path, 'hatfield', session, cwd)
    const records = new BackwardRecords(opened.file)
    let position = opened.size
    let terminal = false
    let reply: string | null = null
    while (position > 0 && records.bytesRead < 32 * 1024 * 1024) {
      const record = await records.before(position)
      position = record.start
      if (!record.terminated || !record.line.trim()) continue
      const value: unknown = JSON.parse(record.line)
      if (
        !isPlainObject(value) ||
        value.run_id !== session ||
        !isPlainObject(value.payload) ||
        typeof value.seq !== 'number'
      )
        continue
      if (String(value.seq) === turnId)
        return value.type === 'turn_advanced' &&
          terminal &&
          (await generation(opened.file)).generation === opened.generation
          ? reply === null
            ? null
            : { text: reply, generation: opened.generation }
          : null
      if (value.seq < Number(turnId)) return null
      if (value.type === 'turn_advanced' && value.payload.resumes_execution === true) {
        terminal = false
        reply = null
      }
      if (value.type === 'agent_end') {
        terminal = true
        reply = null
      } else if (terminal && reply === null && value.type === 'llm_step_completed')
        reply = assistantText(value.payload.assistant_message)
    }
    return null
  } catch {
    return null
  } finally {
    await opened?.file.close()
  }
}
