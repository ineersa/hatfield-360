import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { MailProvider } from './agent-mail-protocol'
import { isPlainObject } from '../../shared/plain-object'

type Entry = { role: string; text: string; turn: string | null }
const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024

function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isPlainObject)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function entries(value: unknown, provider: MailProvider, session: string, tools: boolean): Entry[] {
  if (!isPlainObject(value)) return []
  if (provider === 'claude') {
    if (value.sessionId !== session || !isPlainObject(value.message)) return []
    const message = value.message
    if (message.role !== 'user' && message.role !== 'assistant') return []
    const text = messageText(message.content)
    const result: Entry[] = text ? [{ role: message.role, text, turn: null }] : []
    if (tools && Array.isArray(message.content)) {
      for (const block of message.content)
        if (isPlainObject(block) && (block.type === 'tool_result' || block.type === 'tool_use'))
          result.push({ role: 'tool', text: JSON.stringify(block), turn: null })
    }
    return result
  }
  if (value.run_id !== session || !isPlainObject(value.payload)) return []
  const payload = value.payload
  const turn = typeof value.turn_no === 'number' ? String(value.turn_no) : null
  if (value.type === 'llm_step_completed' && isPlainObject(payload.assistant_message)) {
    const text =
      messageText(payload.assistant_message.content) ||
      (typeof payload.text === 'string' ? payload.text : '')
    return text ? [{ role: 'assistant', text, turn }] : []
  }
  if (
    value.type === 'run_started' &&
    isPlainObject(payload.payload) &&
    Array.isArray(payload.payload.messages)
  ) {
    return payload.payload.messages
      .filter(isPlainObject)
      .filter((message) => message.role === 'user')
      .map((message) => ({ role: 'user', text: messageText(message.content), turn }))
  }
  if (tools && typeof value.type === 'string' && value.type.startsWith('tool_'))
    return [{ role: 'tool', text: JSON.stringify(payload), turn }]
  return []
}

/** Opens only a regular session file for reading; never writes or copies provider history. */
export async function readWorkerTranscript(
  path: string,
  provider: MailProvider,
  session: string,
  tools: boolean
): Promise<{ entries: Entry[]; unavailable: string | null }> {
  try {
    if (!isAbsolute(path)) throw new Error('Transcript location is not absolute.')
    const resolved = await realpath(path)
    if (
      provider === 'claude'
        ? basename(resolved) !== `${session}.jsonl`
        : basename(resolved) !== 'events.jsonl' || basename(dirname(resolved)) !== session
    )
      throw new Error('Transcript location does not match the worker session.')
    const file = await open(
      resolved,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW
    )
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_TRANSCRIPT_BYTES)
        throw new Error('Transcript is not a regular file within the 32 MiB read bound.')
      const buffer = Buffer.alloc(info.size)
      let bytesRead = 0
      while (bytesRead < buffer.length) {
        const chunk = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
        if (chunk.bytesRead === 0) break
        bytesRead += chunk.bytesRead
      }
      const records: Entry[] = []
      let lines = 0
      for (const line of buffer.subarray(0, bytesRead).toString('utf8').split('\n')) {
        if (++lines % 256 === 0) await setImmediate()
        if (!line.trim()) continue
        try {
          records.push(...entries(JSON.parse(line) as unknown, provider, session, tools))
        } catch {
          /* An append may leave the last record incomplete. */
        }
      }
      return { entries: records, unavailable: null }
    } finally {
      await file.close()
    }
  } catch (error) {
    return {
      entries: [],
      unavailable: error instanceof Error ? error.message : 'Transcript unavailable.'
    }
  }
}
