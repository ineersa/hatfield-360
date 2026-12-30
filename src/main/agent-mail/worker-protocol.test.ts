import { describe, expect, it } from 'vitest'
import { parseStatusRequest } from '../agent-status/status-protocol'
import { parseMailReply, parseMailRequest } from './agent-mail-protocol'

const envelope = {
  version: 1,
  launchId: 'launch',
  token: 'token',
  eventId: 'event',
  sequence: 1,
  sessionId: 'session',
  sessionEpoch: 1
}

describe('worker observability protocol', () => {
  it('rejects lying truncation metadata and accepts explicit unavailable input content', () => {
    const input = {
      ...envelope,
      kind: 'input.requested',
      requestId: 'permission',
      inputType: 'permission',
      tool: 'bash',
      prompt: null
    }
    expect(parseStatusRequest(input)).toEqual(input)
    expect(
      parseStatusRequest({
        ...envelope,
        kind: 'turn.ended',
        turnId: 'turn',
        reason: 'completed',
        pendingWork: null,
        response: null,
        cancelledBy: null,
        error: null
      })
    ).toMatchObject({ kind: 'turn.ended', response: null })
    expect(
      parseStatusRequest({ ...input, prompt: { text: 'allow', totalLength: 3, truncated: false } })
    ).toBe('invalid')
    expect(
      parseStatusRequest({ ...input, prompt: { text: 'allow', totalLength: 10, truncated: false } })
    ).toBe('invalid')
    expect(
      parseStatusRequest({
        ...input,
        prompt: { text: 'x'.repeat(4001), totalLength: 4001, truncated: false }
      })
    ).toBe('invalid')
    expect(parseStatusRequest({ ...envelope, kind: 'session.ended' })).toEqual({
      ...envelope,
      kind: 'session.ended'
    })
  })

  it('validates read pages and preserves typed own-worker refusals', () => {
    expect(
      parseMailRequest({ type: 'read', id: 2, name: 'otter', view: 'transcript', limit: 4001 })
    ).toBeNull()
    expect(
      parseMailRequest({
        type: 'read',
        id: 2,
        name: 'otter',
        view: 'reply',
        cursor: 'opaque',
        limit: 100
      })
    ).toEqual({ type: 'read', id: 2, name: 'otter', view: 'reply', cursor: 'opaque', limit: 100 })
    expect(parseMailReply({ type: 'result', id: 2, ok: false, error: 'not-your-worker' })).toEqual({
      type: 'result',
      id: 2,
      ok: false,
      error: 'not-your-worker'
    })
    expect(
      parseMailReply({
        type: 'result',
        id: 2,
        ok: true,
        worker: 'otter',
        reading: {
          view: 'reply',
          content: 'done',
          nextCursor: null,
          totalLength: 4,
          incomplete: false
        }
      })
    ).toEqual({
      type: 'result',
      id: 2,
      ok: true,
      worker: 'otter',
      reading: {
        view: 'reply',
        content: 'done',
        nextCursor: null,
        totalLength: 4,
        incomplete: false
      }
    })
  })

  it('parses optional provider and requested settings on start and resume replies while accepting older replies', () => {
    expect(parseMailReply({ type: 'result', id: 3, ok: true, worker: 'otter-217' })).toEqual({
      type: 'result',
      id: 3,
      ok: true,
      worker: 'otter-217'
    })
    expect(
      parseMailReply({
        type: 'result',
        id: 4,
        ok: true,
        worker: 'otter-217',
        provider: 'hatfield',
        requested: { model: 'gpt-5', reasoning: 'high' }
      })
    ).toEqual({
      type: 'result',
      id: 4,
      ok: true,
      worker: 'otter-217',
      provider: 'hatfield',
      requested: { model: 'gpt-5', reasoning: 'high' }
    })
    expect(
      parseMailReply({
        type: 'result',
        id: 5,
        ok: true,
        worker: 'otter-217',
        provider: 'claude',
        requested: null
      })
    ).toEqual({
      type: 'result',
      id: 5,
      ok: true,
      worker: 'otter-217',
      provider: 'claude',
      requested: null
    })
    expect(
      parseMailReply({
        type: 'result',
        id: 6,
        ok: true,
        worker: 'otter-217',
        provider: 'unknown-provider'
      })
    ).toBeNull()
    expect(
      parseMailReply({
        type: 'result',
        id: 7,
        ok: true,
        worker: 'otter-217',
        requested: { model: '--bad', reasoning: null }
      })
    ).toBeNull()
  })

  it('accepts unknown peer state on roster replies and rejects unrecognized states', () => {
    const agent = {
      name: 'otter-217',
      provider: 'agy',
      project: 'docs',
      cwd: '/work/docs',
      title: null,
      state: 'unknown',
      receiving: true,
      you: false,
      worker: true,
      lead: 'heron-482',
      yours: true
    }
    expect(parseMailReply({ type: 'result', id: 8, ok: true, agents: [agent] })).toEqual({
      type: 'result',
      id: 8,
      ok: true,
      agents: [agent]
    })
    expect(
      parseMailReply({
        type: 'result',
        id: 9,
        ok: true,
        agents: [{ ...agent, state: 'bogus' }]
      })
    ).toBeNull()
  })
})
