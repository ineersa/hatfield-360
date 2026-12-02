import { describe, expect, it } from 'vitest'
import type { StatusEvent } from '../agent-status/status-protocol'
import { matchesDeliveredText, WorkerObservation } from './worker-observation'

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
  schedules: [],
  tool: null
}

describe('worker state-change notices', () => {
  it('retains ordinary notice history during a pending close while delivering context warnings', () => {
    const observation = new WorkerObservation()
    const prompt: StatusEvent = {
      ...envelope,
      kind: 'prompt.submitted',
      origin: 'user',
      text: { text: 'Continue', totalLength: 8, truncated: false }
    }
    expect(observation.observe(prompt, 'otter', false, false, false, true)).toBeUndefined()
    expect(observation.lastNotice).toBe(
      "A prompt was submitted in worker otter's pane (by the user):\nContinue"
    )
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 80, windowTokens: 100 } },
        'otter',
        false,
        true,
        false,
        true
      )
    ).toBe('Worker otter has used 80% of its context (80 of 100 tokens).')
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 90, windowTokens: 100 } },
        'otter',
        false
      )
    ).toBeUndefined()
  })

  it('uses exact integer percentages for ordinary counts and safe-integer boundary reports', () => {
    const observation = new WorkerObservation()
    observation.observe(
      { ...idle, context: { usedTokens: 58000, windowTokens: 100000 } },
      'otter',
      false
    )
    expect(observation.reportedStatus.contextUsed?.percent).toBe(58)
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 7205759403792791, windowTokens: 9007199254740989 } },
        'otter',
        false
      )
    ).toBeUndefined()
    expect(observation.reportedStatus.contextUsed?.percent).toBe(79)
  })

  it('clears current context and model on session end and process close', () => {
    const observation = new WorkerObservation()
    const high = { ...idle, context: { usedTokens: 90, windowTokens: 100 }, model: 'model-a' }
    observation.observe(high, 'otter', false)
    expect(observation.reportedStatus.model).toBe('model-a')
    observation.observe({ ...envelope, kind: 'session.ended' }, 'otter', false)
    expect(observation.reportedStatus).toEqual({
      contextUsed: null,
      model: null,
      unavailable: ['contextUsed', 'model']
    })
    observation.observe({ ...high, sessionEpoch: 2 }, 'otter', false)
    observation.closed()
    expect(observation.reportedStatus).toEqual({
      contextUsed: null,
      model: null,
      unavailable: ['contextUsed', 'model']
    })
  })

  it('reports context and model independently without inferring an unknown window', () => {
    const observation = new WorkerObservation()
    expect(observation.reportedStatus).toEqual({
      contextUsed: null,
      model: null,
      unavailable: ['contextUsed', 'model']
    })
    observation.observe(
      { ...idle, context: { usedTokens: 1000, windowTokens: null } },
      'otter',
      false
    )
    expect(observation.reportedStatus).toEqual({
      contextUsed: { usedTokens: 1000, windowTokens: null, percent: null },
      model: null,
      unavailable: ['model']
    })
    observation.observe({ ...idle, model: 'model-a' }, 'otter', false)
    expect(observation.reportedStatus).toEqual({
      contextUsed: null,
      model: 'model-a',
      unavailable: ['contextUsed']
    })
    observation.observe(
      { ...idle, context: { usedTokens: 150, windowTokens: 100 }, model: 'model-b' },
      'otter',
      false
    )
    expect(observation.reportedStatus).toEqual({
      contextUsed: { usedTokens: 150, windowTokens: 100, percent: 100 },
      model: 'model-b',
      unavailable: []
    })
    observation.observe({ ...idle, context: null, model: null }, 'otter', false)
    expect(observation.reportedStatus).toEqual({
      contextUsed: null,
      model: null,
      unavailable: ['contextUsed', 'model']
    })
  })

  it('notifies once per fill, preserves the latch across unknown reports, and resets below 80%', () => {
    const observation = new WorkerObservation()
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 799, windowTokens: 1000 } },
        'otter',
        false
      )
    ).toBeUndefined()
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 800, windowTokens: 1000 } },
        'otter',
        false
      )
    ).toBe('Worker otter has used 80% of its context (800 of 1000 tokens).')
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 900, windowTokens: 1000 } },
        'otter',
        false
      )
    ).toBeUndefined()
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 950, windowTokens: null } },
        'otter',
        false
      )
    ).toBeUndefined()
    expect(observation.observe(idle, 'otter', false)).toBeUndefined()
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 990, windowTokens: 1000 } },
        'otter',
        false
      )
    ).toBeUndefined()
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 100, windowTokens: 1000 } },
        'otter',
        false
      )
    ).toBeUndefined()
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 850, windowTokens: 1000 } },
        'otter',
        false
      )
    ).toBe('Worker otter has used 85% of its context (850 of 1000 tokens).')
  })

  it('notifies on a high resumed baseline and resets on a new session or epoch', () => {
    const observation = new WorkerObservation()
    const high = { ...idle, context: { usedTokens: 90, windowTokens: 100 }, model: 'model-a' }
    expect(
      observation.observe(
        { ...idle, context: { usedTokens: 1, windowTokens: null } },
        'otter',
        false,
        true,
        true
      )
    ).toBeUndefined()
    expect(observation.observe(high, 'otter', false, true, true)).toBe(
      'Worker otter has used 90% of its context (90 of 100 tokens).'
    )
    expect(observation.observe(high, 'otter', false, true, true)).toBeUndefined()
    expect(observation.observe({ ...high, sessionId: 'new' }, 'otter', false)).toBe(
      'Worker otter has used 90% of its context (90 of 100 tokens).'
    )
    expect(
      observation.observe({ ...high, sessionId: 'new', sessionEpoch: 2 }, 'otter', false)
    ).toBe('Worker otter has used 90% of its context (90 of 100 tokens).')
    observation.observe({ ...ended, sessionId: 'third', sessionEpoch: 3 }, 'otter', false)
    expect(observation.reportedStatus).toEqual({
      contextUsed: null,
      model: null,
      unavailable: ['contextUsed', 'model']
    })
    expect(observation.retained().reportedStatus).toEqual({
      contextUsed: null,
      model: null,
      unavailable: ['contextUsed', 'model']
    })
  })

  it('does not lose a context notice when a snapshot also settles a legacy turn', () => {
    const observation = new WorkerObservation()
    const notice = observation.observe(
      {
        ...idle,
        turn: { id: 'turn', status: 'completed', response: 'Done' },
        context: { usedTokens: 80, windowTokens: 100 }
      },
      'otter',
      false,
      true
    )
    expect(
      notice?.startsWith(
        'Worker otter has used 80% of its context (80 of 100 tokens).\nWorker otter finished its turn and is idle.'
      )
    ).toBe(true)
    expect(notice?.split('Its reply:\n\n')[1]).toBe('Done')
  })

  it('keeps legacy text and defers its notice until background work is gone', () => {
    const observation = new WorkerObservation()
    const legacy: StatusEvent = {
      ...idle,
      kind: 'session.snapshot',
      provider: 'hatfield',
      turn: { id: 'old', status: 'completed', response: 'legacy reply' },
      attention: null,
      activeSubagents: 1,
      backgroundScripts: 0,
      tool: null
    }
    expect(observation.observe(legacy, 'otter', false, true)).toBeUndefined()
    expect(observation.reply?.text).toBe('legacy reply')
    expect(observation.observe({ ...legacy, activeSubagents: 0 }, 'otter', false, true)).toContain(
      'Its reply:\n\nlegacy reply'
    )
    expect(observation.state).toBe('idle')
    expect(observation.replyLengthKnown).toBe(false)
  })

  it('settles mailbox-only deferral despite unsupported counters but never during attention or another turn', () => {
    const observation = new WorkerObservation()
    observation.observe(ended, 'otter', true)
    expect(
      observation.observe(
        { ...idle, activeSubagents: null, backgroundScripts: null },
        'otter',
        false
      )
    ).toContain('and is idle')
    const pending = new WorkerObservation()
    pending.observe({ ...ended, pendingWork: true }, 'otter', false)
    expect(
      pending.observe({ ...idle, attention: { id: 'ask', reason: 'question' } }, 'otter', false)
    ).toBeUndefined()
    expect(pending.state).toBe('needs-input')
    expect(
      pending.observe({ ...idle, turn: { id: 'new', status: 'working' } }, 'otter', false)
    ).toBeUndefined()
    expect(pending.observe(idle, 'otter', false)).toBeUndefined()
  })

  it('honors terminal state over stale working snapshots and retains detail across reopen', () => {
    const observation = new WorkerObservation()
    observation.observe({ ...idle, turn: { id: 'turn', status: 'working' } }, 'otter', false)
    observation.observe(ended, 'otter', false)
    observation.observe({ ...idle, turn: { id: 'turn', status: 'working' } }, 'otter', false)
    expect(observation.state).toBe('idle')
    expect(observation.turnStartedAt).toBeNull()
    expect(observation.retained().reply?.text).toBe('Done')
    expect(observation.retained().capabilities).toEqual([])
    expect(
      observation.observe({ ...envelope, kind: 'session.ended' }, 'otter', false)
    ).toBeUndefined()
    observation.closed('exit code 2')
    expect(observation.exitReason).toBe('exit code 2')
    expect(observation.endNotified).toBe(false)
  })

  it('matches a bounded launch-prompt echo by exact prefix and true length', () => {
    expect(
      matchesDeliveredText(
        { text: 'brief', totalLength: 9000, truncated: true },
        { text: 'brief contents', totalLength: 9000 }
      )
    ).toBe(true)
    expect(
      matchesDeliveredText(
        { text: 'brief', totalLength: 9001, truncated: true },
        { text: 'brief contents', totalLength: 9000 }
      )
    ).toBe(false)
    expect(
      matchesDeliveredText(
        { text: 'other', totalLength: 9000, truncated: true },
        { text: 'brief contents', totalLength: 9000 }
      )
    ).toBe(false)
  })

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
    expect(observation.observe(idle, 'otter', false)).toContain('and is idle')
    expect(observation.observe(idle, 'otter', false)).toBeUndefined()
    expect(observation.observe(ended, 'otter', false)).toBeUndefined()
  })

  it('defers queued mail but never waits forever on unavailable background telemetry', () => {
    const observation = new WorkerObservation()
    expect(observation.observe(ended, 'otter', true)).toBeUndefined()
    expect(
      observation.observe({ ...ended, turnId: 'next', pendingWork: null }, 'otter', false)
    ).toContain('and is idle')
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
    expect(observation.observe(input, 'otter', false)).toBeUndefined()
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
  it('reports unavailable replies and counts the preview actually received', () => {
    const observation = new WorkerObservation()
    expect(observation.observe({ ...ended, response: null }, 'otter', false)).toContain(
      'does not report its reply'
    )
    expect(
      observation.observe(
        { ...ended, turnId: 'short', response: { text: 'abc', totalLength: 800, truncated: true } },
        'otter',
        false
      )
    ).toContain('797 omitted')
  })

  it('clears snapshot-only attention when the same working turn resumes', () => {
    const observation = new WorkerObservation()
    observation.observe(
      {
        ...idle,
        turn: { id: 'turn', status: 'working' },
        attention: { id: 'request', reason: 'permission' }
      },
      'otter',
      false
    )
    expect(observation.state).toBe('needs-input')
    observation.observe({ ...idle, turn: { id: 'turn', status: 'working' } }, 'otter', false)
    expect(observation.state).toBe('working')
  })

  it('retains other active inputs when the newest request resolves', () => {
    const observation = new WorkerObservation()
    const input = {
      ...envelope,
      kind: 'input.requested' as const,
      requestId: 'first',
      inputType: 'permission' as const,
      tool: null,
      prompt: null
    }
    expect(observation.observe(input, 'otter', false)).toContain('(permission)')
    observation.observe({ ...input, requestId: 'second' }, 'otter', false)
    observation.observe(
      { ...envelope, kind: 'input.resolved', requestId: 'second' },
      'otter',
      false
    )
    expect(observation.input?.requestId).toBe('first')
    expect(observation.inputCount).toBe(1)
    expect(observation.state).toBe('needs-input')
  })

  it('does not treat unknown inventories as clearing known background work', () => {
    const observation = new WorkerObservation()
    expect(
      observation.observe({ ...idle, activeSubagents: 1 }, 'otter', false, true)
    ).toBeUndefined()
    expect(
      observation.observe(
        { ...idle, activeSubagents: null, backgroundScripts: null, schedules: null },
        'otter',
        false,
        true
      )
    ).toBeUndefined()
    expect(observation.pendingWork).toBe(true)
    expect(observation.observe(idle, 'otter', false, true)).toContain('and is idle')
  })

  it('preserves a rich retained reply when resume first supplies a legacy preview', () => {
    const observation = new WorkerObservation()
    observation.observe(ended, 'otter', false)
    const retained = observation.retained()
    retained.observe(
      { ...idle, turn: { id: 'turn', status: 'completed', response: 'D' } },
      'otter',
      false,
      true
    )
    expect(retained.reply).toEqual({ text: 'Done', totalLength: 4, truncated: false })
    expect(retained.replyLengthKnown).toBe(true)
  })
})
