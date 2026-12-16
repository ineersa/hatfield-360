import { describe, expect, it } from 'vitest'
import { parseHistoryRequest } from './task-history-session'

describe('parseHistoryRequest', () => {
  it('takes a scope by kind, or one repository by id only', () => {
    expect(parseHistoryRequest({ kind: 'open', scope: { kind: 'tracked', extra: 1 } })).toEqual({
      kind: 'open',
      scope: { kind: 'tracked' }
    })
    expect(
      parseHistoryRequest({ kind: 'open', scope: { kind: 'repository', id: 'o/r', url: 'x' } })
    ).toEqual({ kind: 'open', scope: { kind: 'repository', id: 'o/r' } })
  })

  it('refuses a cursor, URL or unknown kind in place of a request', () => {
    expect(parseHistoryRequest({ kind: 'page', session: 's', cursor: 'Y3Vyc29y' })).toBeNull()
    expect(
      parseHistoryRequest({ kind: 'open', scope: { kind: 'url', id: 'https://x' } })
    ).toBeNull()
    expect(parseHistoryRequest({ kind: 'older', session: 's' })).toBeNull()
  })

  it('refuses a query that is too long or carries a credential', () => {
    expect(parseHistoryRequest({ kind: 'older', session: 's', query: 'x'.repeat(257) })).toBeNull()
    expect(
      parseHistoryRequest({
        kind: 'older',
        session: 's',
        query: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
      })
    ).toBeNull()
    expect(parseHistoryRequest({ kind: 'older', session: 's', query: 'login bug' })).toEqual({
      kind: 'older',
      session: 's',
      query: 'login bug'
    })
  })
})
