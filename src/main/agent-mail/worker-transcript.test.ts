import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readWorkerTranscript } from './worker-transcript'
import { readPage } from './worker-reading'

describe('provider session reading', () => {
  it('reads Claude text without tool output and pages without modifying the session', async () => {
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
      expect(await readWorkerTranscript(path, 'claude', 'session', false)).toEqual({
        entries: [
          { role: 'user', text: 'Fix it', turn: null },
          { role: 'assistant', text: 'Fixed it', turn: null }
        ],
        unavailable: null
      })
      const included = await readWorkerTranscript(path, 'claude', 'session', true)
      expect(included.entries[1]?.text).toContain('secret output')
      const first = readPage('reply', 'Fixed it', undefined, 5)
      expect(first?.content).toBe('Fixed')
      expect(readPage('reply', 'Fixed it', first?.nextCursor ?? undefined, 5)).toEqual({
        view: 'reply',
        content: ' it',
        nextCursor: null,
        totalLength: 8,
        incomplete: false
      })
      expect(await readFile(path, 'utf8')).toBe(source)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('reads Hatfield canonical events, rejects unrelated identities and tolerates an incomplete append', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'h360-events-'))
    const session = join(directory, '42')
    const path = join(session, 'events.jsonl')
    const source =
      [
        {
          run_id: '42',
          turn_no: 2,
          type: 'llm_step_completed',
          payload: { assistant_message: { role: 'assistant', content: 'Completed' } }
        },
        {
          run_id: 'other',
          turn_no: 3,
          type: 'llm_step_completed',
          payload: { assistant_message: { role: 'assistant', content: 'Not ours' } }
        },
        { run_id: '42', turn_no: 2, type: 'tool_execution_end', payload: { result: 'output' } }
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n{"run_id":'
    try {
      await mkdir(session)
      await writeFile(path, source)
      expect(await readWorkerTranscript(path, 'hatfield', '42', false)).toEqual({
        entries: [{ role: 'assistant', text: 'Completed', turn: '2' }],
        unavailable: null
      })
      expect((await readWorkerTranscript(path, 'hatfield', 'other', false)).unavailable).toBe(
        'Transcript location does not match the worker session.'
      )
      expect(await readFile(path, 'utf8')).toBe(source)
      expect(readPage('reply', 'changed', 'bad', 10)).toBeNull()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
