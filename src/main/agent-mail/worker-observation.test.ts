import { describe, expect, it } from 'vitest'
import type { StatusEvent } from '../agent-status/status-protocol'
import { WorkerObservation } from './worker-observation'

const envelope = {
  version: 1 as const,
  launchId: 'launch',
  eventId: 'event',
  sequence: 1,
  sessionId: 'session',
  sessionEpoch: 1
}
const ended: Extract<StatusEvent, { kind: 'turn.ended' }> = {
  ...envelope,
  kind: 'turn.ended',
  turnId: 'turn',
  reason: 'completed',
  pendingWork: false,
  response: { text: 'Done', totalLength: 4, truncated: false },
  cancelledBy: null,
  error: null
}
const idle: StatusEvent = {
  ...envelope,
  kind: 'session.snapshot',
  provider: 'hatfield',
  turn: { id: 'turn', status: 'completed' },
  attention: null,
  activeSubagents: 0,
  backgroundScripts: 0,
  tool: null
}

describe('worker state-change notices', () => {
  it('keeps the beginning and total length while storing the entire reported reply', () => {
    const observation = new WorkerObservation()
    const response = { text: 'START' + 'x'.repeat(500) + 'END', totalLength: 508, truncated: false }
    const notice = observation.observe({ ...ended, response }, 'otter', false)
    expect(notice).toContain('508 characters total; 8 omitted; read_worker')
    expect(notice).toContain('START')
    expect(notice).not.toContain('END')
    expect(observation.reply?.text).toHaveLength(508)
    expect(observation.observe({ ...ended, response }, 'otter', false)).toBeUndefined()
  })

  it('suppresses completion during background work, then settles once on an idle snapshot', () => {
    const observation = new WorkerObservation()
    expect(observation.observe({ ...ended, pendingWork: true }, 'otter', false)).toBeUndefined()
    expect(observation.observe(idle, 'otter', false)).toContain('finished and is idle')
    expect(observation.observe(idle, 'otter', false)).toBeUndefined()
    expect(observation.observe(ended, 'otter', false)).toBeUndefined()
  })

  it('defers queued mail but never waits forever on unavailable background telemetry', () => {
    const observation = new WorkerObservation()
    expect(observation.observe(ended, 'otter', true)).toBeUndefined()
    expect(
      observation.observe({ ...ended, turnId: 'next', pendingWork: null }, 'otter', false)
    ).toContain('finished and is idle')
    expect(observation.observe(idle, 'otter', false)).toBeUndefined()
  })

  it('reports one input episode, resolves it and preserves cancellation attribution', () => {
    const observation = new WorkerObservation()
    const input: StatusEvent = {
      ...envelope,
      kind: 'input.requested',
      requestId: 'question',
      inputType: 'permission',
      tool: 'bash',
      prompt: { text: 'Allow rm?', totalLength: 9, truncated: false }
    }
    expect(observation.observe(input, 'otter', false)).toContain('for bash:\nAllow rm?')
    expect(observation.observe(input, 'otter', false)).toBeUndefined()
    observation.observe(
      { ...envelope, kind: 'input.resolved', requestId: 'question' },
      'otter',
      false
    )
    expect(observation.input).toBeNull()
    expect(observation.cancelled('turn', 'otter')).toContain('cancelled by lead')
    expect(observation.observe({ ...ended, reason: 'cancelled' }, 'otter', false)).toBeUndefined()
  })

  it('does not attribute an unknown prompt origin or invent a missing failure error', () => {
    const observation = new WorkerObservation()
    expect(
      observation.observe(
        {
          ...envelope,
          kind: 'prompt.submitted',
          origin: 'unknown',
          text: { text: 'New task', totalLength: 8, truncated: false }
        },
        'otter',
        false
      )
    ).toContain('origin unknown')
    expect(observation.observe({ ...ended, reason: 'failed' }, 'otter', false)).toContain(
      'Provider does not report this information'
    )
    expect(
      observation.observe(
        {
          ...envelope,
          kind: 'session.ended',
          reason: 'crash',
          error: { text: 'Fatal', totalLength: 5, truncated: false }
        },
        'otter',
        false
      )
    ).toContain('crash.\nFatal')
  })
})
