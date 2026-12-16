import { describe, expect, it } from 'vitest'
import type { Task } from '../../shared/task-board-api'
import { HISTORY_WINDOW, type HistoryRow } from '../../shared/task-history-api'
import { parseHistoryDetails, parseHistoryRequest, rememberShown } from './task-history-session'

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

const doneRow = (number: number, day: number): HistoryRow => ({
  repository: 'o/r',
  task: {
    number,
    title: `Task ${number}`,
    excerpt: '',
    url: `https://github.com/o/r/issues/${number}`,
    closed: true,
    updatedAt: new Date(Date.UTC(2026, 0, 1) + day * 60_000).toISOString(),
    stage: 'DONE',
    author: null,
    assignees: [],
    pullRequests: [],
    branches: []
  } satisfies Task
})

describe('rememberShown', () => {
  it('keeps what the renderer keeps: past the window, the newest rows may be read no more', () => {
    const shown = new Map<string, HistoryRow>()
    rememberShown(
      shown,
      Array.from({ length: HISTORY_WINDOW }, (_each, index) => doneRow(index + 1, index))
    )
    expect(shown.size).toBe(HISTORY_WINDOW)
    // Two older rows read further back let the two newest go.
    rememberShown(shown, [doneRow(5001, -1), doneRow(5002, -2)])
    expect(shown.size).toBe(HISTORY_WINDOW)
    expect(shown.has(`o/r#${HISTORY_WINDOW}`)).toBe(false)
    expect(shown.has(`o/r#${HISTORY_WINDOW - 1}`)).toBe(false)
    expect(shown.has(`o/r#${HISTORY_WINDOW - 2}`)).toBe(true)
    expect(shown.has('o/r#5002')).toBe(true)
  })
})
