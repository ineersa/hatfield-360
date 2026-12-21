import { describe, expect, it } from 'vitest'
import { parseStatusRequest, type StatusEvent } from './status-protocol'
import { StatusState } from './status-state'

const snapshot: Extract<StatusEvent, { kind: 'session.snapshot' }> = {
  version: 1,
  kind: 'session.snapshot',
  launchId: 'launch',
  eventId: 'first',
  sequence: 1,
  sessionEpoch: 1,
  sessionId: 'session',
  provider: 'hatfield',
  turn: null,
  attention: null,
  activeSubagents: null,
  backgroundScripts: null,
  tool: null
}
const request = { ...snapshot, token: 'token' }

describe('snapshot context, model and reasoning protocol', () => {
  it('accepts optional, null and independently reported values', () => {
    for (const fields of [
      {},
      { context: null, model: null, reasoning: null },
      { context: { usedTokens: 0, windowTokens: null }, reasoning: 'high' },
      {
        context: { usedTokens: Number.MAX_SAFE_INTEGER, windowTokens: 1 },
        model: '🦦'.repeat(200),
        reasoning: '🦦'.repeat(64)
      }
    ])
      expect(parseStatusRequest({ ...request, ...fields })).toMatchObject({
        kind: 'session.snapshot'
      })
  })

  it('rejects malformed context objects, unsafe counts and invalid model or reasoning text', () => {
    expect(
      parseStatusRequest({
        ...request,
        context: { usedTokens: 1, windowTokens: 100 },
        model: 'model-a',
        reasoning: 'medium'
      })
    ).toMatchObject({ kind: 'session.snapshot' })
    for (const context of [
      {},
      { usedTokens: 0 },
      { usedTokens: 0, windowTokens: 0 },
      { usedTokens: -1, windowTokens: 100 },
      { usedTokens: 0.5, windowTokens: 100 },
      { usedTokens: Number.MAX_SAFE_INTEGER + 1, windowTokens: 100 },
      { usedTokens: 1, windowTokens: Number.MAX_SAFE_INTEGER + 1 },
      { usedTokens: 1, windowTokens: 1.5 },
      { usedTokens: 1, windowTokens: '100' },
      { usedTokens: 1, windowTokens: 100, extra: true }
    ])
      expect(parseStatusRequest({ ...request, context })).toBe('invalid')
    for (const model of [42, 'x'.repeat(201), '\ud800'])
      expect(parseStatusRequest({ ...request, model })).toBe('invalid')
    for (const reasoning of ['', 42, 'x'.repeat(65), '\ud800'])
      expect(parseStatusRequest({ ...request, reasoning })).toBe('invalid')
  })

  it('advertises support only on accepted or duplicate existing capability probes', () => {
    const state = new StatusState()
    const probe: StatusEvent = {
      version: 1,
      launchId: 'launch',
      sessionId: 'session',
      sessionEpoch: 1,
      kind: 'worker.capabilities',
      eventId: 'probe',
      sequence: 2,
      events: []
    }
    expect(parseStatusRequest({ ...probe, token: 'token' })).toMatchObject({
      kind: 'worker.capabilities'
    })
    expect(state.accept(probe, 'probe')).toEqual({ ok: false, error: 'state' })
    expect(state.accept(snapshot, 'first')).toEqual({ ok: true, status: 'accepted' })
    expect(state.accept(probe, 'probe')).toEqual({
      ok: true,
      status: 'accepted',
      capabilities: ['snapshot.context', 'snapshot.reasoning']
    })
    expect(state.accept(probe, 'probe')).toEqual({
      ok: true,
      status: 'duplicate',
      capabilities: ['snapshot.context', 'snapshot.reasoning']
    })
    expect(state.accept({ ...probe, eventId: 'stale' }, 'stale')).toEqual({
      ok: true,
      status: 'stale'
    })
  })

  it('retains reported values but clears them on an omitted subsequent snapshot', () => {
    const state = new StatusState()
    state.accept(
      {
        ...snapshot,
        context: { usedTokens: 90, windowTokens: 100 },
        model: 'model-a',
        reasoning: 'high'
      },
      'first'
    )
    expect(state.snapshot()?.telemetry).toMatchObject({
      context: { usedTokens: 90, windowTokens: 100 },
      model: 'model-a',
      reasoning: 'high'
    })
    state.accept({ ...snapshot, sequence: 2, eventId: 'second' }, 'second')
    expect(state.snapshot()?.telemetry).toMatchObject({
      context: null,
      model: null,
      reasoning: null
    })
  })
})
