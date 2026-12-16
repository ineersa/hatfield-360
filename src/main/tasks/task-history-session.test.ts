import { describe, expect, it } from 'vitest'
import { parseHistoryDetails, parseHistoryRequest } from './task-history-session'

describe('parseHistoryRequest', () => {
  it('takes a scope by kind, or one repository by id only', () => {
    expect(
      parseHistoryRequest({ kind: 'open', scope: { kind: 'tracked', extra: 1 }, repositories: [] })
    ).toEqual({ kind: 'open', scope: { kind: 'tracked' }, repositories: [] })
    expect(
      parseHistoryRequest({
        kind: 'open',
        scope: { kind: 'repository', id: 'o/r', url: 'x' },
        repositories: [{ id: 'o/r', confirmation: 'c', url: 'x' }]
      })
    ).toEqual({
      kind: 'open',
      scope: { kind: 'repository', id: 'o/r' },
      repositories: [{ id: 'o/r', confirmation: 'c' }]
    })
  })

  it('refuses a cursor, URL or unknown kind in place of a request', () => {
    expect(parseHistoryRequest({ kind: 'page', session: 's', cursor: 'Y3Vyc29y' })).toBeNull()
    expect(
      parseHistoryRequest({ kind: 'open', scope: { kind: 'url', id: 'https://x' } })
    ).toBeNull()
    expect(parseHistoryRequest({ kind: 'older', session: 's' })).toBeNull()
  })

  it('refuses an open without the board’s listings, or naming a repository twice', () => {
    expect(parseHistoryRequest({ kind: 'open', scope: { kind: 'tracked' } })).toBeNull()
    expect(
      parseHistoryRequest({
        kind: 'open',
        scope: { kind: 'tracked' },
        repositories: [
          { id: 'o/r', confirmation: 'c' },
          { id: 'O/R', confirmation: 'd' }
        ]
      })
    ).toBeNull()
    expect(
      parseHistoryRequest({
        kind: 'open',
        scope: { kind: 'tracked' },
        repositories: Array.from({ length: 257 }, (_each, index) => ({
          id: `o/r${index}`,
          confirmation: 'c'
        }))
      })
    ).toBeNull()
  })

  it('refuses only a query that is too long: any text may be searched for', () => {
    expect(parseHistoryRequest({ kind: 'older', session: 's', query: 'x'.repeat(257) })).toBeNull()
    expect(parseHistoryRequest({ kind: 'older', session: 's', query: '?code=' })).toEqual({
      kind: 'older',
      session: 's',
      query: '?code='
    })
  })
})

describe('parseHistoryDetails', () => {
  it('takes a shown row by session, repository, number and version only', () => {
    const asked = { session: 's', repository: 'o/r', number: 7, updatedAt: '2026-12-01T00:00:00Z' }
    expect(parseHistoryDetails({ ...asked, url: 'https://x', stage: 'TODO' })).toEqual(asked)
    for (const request of [
      null,
      { ...asked, number: 0 },
      { ...asked, number: 2 ** 31 },
      { ...asked, session: undefined },
      { ...asked, updatedAt: 'x'.repeat(65) }
    ])
      expect(parseHistoryDetails(request)).toBeNull()
  })
})
