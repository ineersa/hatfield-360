import { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readHatfieldReply, readWorkerTranscript } from './worker-transcript'
import { readPage } from './worker-reading'

describe('provider session reading', () => {
  it('pages Claude records newest first without tool output and never writes the source', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'h360-transcript-'))
    const path = join(directory, 'session.jsonl')
    const source =
      [
        {
          sessionId: 'session',
          message: { role: 'user', content: [{ type: 'text', text: 'Fix it' }] }
        },
        {
          sessionId: 'session',
          message: { role: 'user', content: [{ type: 'tool_result', content: 'secret output' }] }
        },
        {
          sessionId: 'session',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed it' }] }
        }
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n'
    try {
      await writeFile(path, source)
      const all = await readWorkerTranscript(path, 'claude', 'session', directory, false)
      expect(all).toEqual({
        view: 'transcript',
        content:
          '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n',
        totalLength: null,
        nextCursor: null,
        incomplete: false
      })
      expect(
        (await readWorkerTranscript(path, 'claude', 'session', directory, true))?.content
      ).toContain('secret output')
      const first = await readWorkerTranscript(
        path,
        'claude',
        'session',
        directory,
        false,
        undefined,
        5
      )
      const rest = await readWorkerTranscript(
        path,
        'claude',
        'session',
        directory,
        false,
        first?.nextCursor ?? undefined
      )
      expect(first?.content).toBe('{"rol')
      expect((first?.content ?? '') + (rest?.content ?? '')).toBe(
        '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n'
      )
      expect(await readFile(path, 'utf8')).toBe(source)
      await appendFile(
        path,
        JSON.stringify({
          sessionId: 'session',
          message: { role: 'user', content: [{ type: 'tool_result', content: 'new output' }] }
        }) + '\n'
      )
      expect(
        await readWorkerTranscript(
          path,
          'claude',
          'session',
          directory,
          false,
          first?.nextCursor ?? undefined
        )
      ).toBeNull()
      const page = readPage('reply', 'Fixed 😀', undefined, 6)
      expect(page?.content).toBe('Fixed ')
      expect(readPage('reply', 'Fixed 😀', page?.nextCursor ?? undefined, 5)).toEqual({
        view: 'reply',
        content: '😀',
        totalLength: 7,
        incomplete: false,
        nextCursor: null
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('binds Hatfield replies to exact opening sequences and transcript reads to the project', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'h360-events-'))
    const session = join(directory, '.hatfield', 'sessions', '42')
    const path = join(session, 'events.jsonl')
    const source =
      [
        { run_id: '42', seq: 1, turn_no: 2, type: 'turn_advanced', payload: {} },
        {
          run_id: '42',
          seq: 2,
          turn_no: 2,
          type: 'agent_command_applied',
          payload: { kind: 'follow_up', text: 'Please fix' }
        },
        {
          run_id: '42',
          seq: 3,
          turn_no: 2,
          type: 'llm_step_completed',
          payload: {
            assistant_message: { role: 'assistant', content: [{ type: 'text', text: 'prefix-A' }] }
          }
        },
        { run_id: '42', seq: 4, turn_no: 2, type: 'agent_end', payload: { reason: 'completed' } },
        { run_id: '42', seq: 5, turn_no: 3, type: 'turn_advanced', payload: {} },
        {
          run_id: '42',
          seq: 6,
          turn_no: 3,
          type: 'llm_step_completed',
          payload: {
            assistant_message: { role: 'assistant', content: [{ type: 'text', text: 'prefix-B' }] }
          }
        },
        { run_id: '42', seq: 7, turn_no: 3, type: 'agent_end', payload: { reason: 'completed' } }
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n{"run_id":'
    try {
      await mkdir(session, { recursive: true })
      await writeFile(path, source)
      expect(await readHatfieldReply(path, '42', directory, '1')).toBe('prefix-A')
      expect(await readHatfieldReply(path, '42', directory, '5')).toBe('prefix-B')
      expect(await readHatfieldReply(path, '42', directory, '2')).toBeNull()
      expect((await readWorkerTranscript(path, 'hatfield', '42', directory, false))?.content).toBe(
        '{"role":"assistant","text":"prefix-B","turn":"3"}\n{"role":"assistant","text":"prefix-A","turn":"2"}\n{"role":"user","text":"Please fix","turn":"2"}\n'
      )
      const other = join(directory, 'other-project')
      await mkdir(other)
      expect((await readWorkerTranscript(path, 'hatfield', '42', other, false))?.content).toBe(
        'Transcript location does not match the worker session.'
      )
      expect(await readFile(path, 'utf8')).toBe(source)
      await writeFile(path, '{broken}\n')
      expect(
        (await readWorkerTranscript(path, 'hatfield', '42', directory, false))?.incomplete
      ).toBe(true)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
