import { describe, expect, it } from 'vitest'
import type { HistoryStream } from '../../../../shared/task-history-api'
import { coverageText, historyCoverage, historyGaps } from './history-coverage'

const stream = (
  state: HistoryStream['state'],
  total: number,
  counts: Partial<Pick<HistoryStream, 'dropped' | 'changed'>> = {}
): HistoryStream => ({
  repository: `o/${state}`,
  name: state,
  projects: [],
  viewer: 'octocat',
  field: 'Workflow',
  shown: 0,
  total,
  state,
  readThrough: null,
  dropped: 0,
  changed: 0,
  problem: null,
  ...counts
})

const NOW = Date.parse('2026-12-15T12:00:00Z')

describe('coverageText', () => {
  it('says how much was searched when nothing matched and older tasks remain unread', () => {
    const coverage = historyCoverage([stream('complete', 30), stream('more', 1210)], 130, null)

    expect(coverageText(coverage, 'login', 0, NOW)).toBe(
      'No matches in the 130 newest updated of 1,240'
    )
  })

  it('never calls a search complete while a repository failed', () => {
    const coverage = historyCoverage([stream('complete', 30), stream('failed', 70)], 80, null)

    expect(coverageText(coverage, 'login', 0, NOW)).toBe(
      'No matches in the 80 newest updated of 100 · 1 project not read further'
    )
  })

  it('gives a definite negative once every completed task was read', () => {
    const coverage = historyCoverage([stream('complete', 30), stream('complete', 70)], 100, null)

    expect(coverageText(coverage, 'login', 0, NOW)).toBe('No completed task matches “login”')
  })

  it('gives no definite negative when every repository was read to its end but some tasks weren’t shown', () => {
    const coverage = historyCoverage(
      [stream('complete', 30, { dropped: 2 }), stream('complete', 70, { changed: 1 })],
      97,
      null
    )

    expect(coverageText(coverage, 'login', 0, NOW)).toBe(
      'No matches in the 97 newest updated of 100 · 3 not shown'
    )
  })

  it('gives no definite negative while a project in scope couldn’t be read at all', () => {
    const coverage = historyCoverage([stream('complete', 30)], 30, null, {
      pending: 0,
      above: 0,
      unread: 1
    })

    expect([coverage.complete, coverageText(coverage, 'login', 0, NOW)]).toEqual([
      false,
      'No matches in the 30 newest updated of 30 · 1 project not read'
    ])
  })

  it('offers more while rows read wait to show, though every repository was read to its end', () => {
    const coverage = historyCoverage([stream('complete', 2050)], 2000, null, {
      pending: 50,
      above: 0,
      unread: 0
    })

    expect([coverage.complete, coverage.more]).toEqual([false, true])
  })

  it('names where the list starts once newer rows were let go', () => {
    const coverage = historyCoverage([stream('complete', 3000)], 2000, '2026-03-04T10:00:00Z')

    expect(coverageText(coverage, '', 0, NOW)).toBe('2,000 updated 4 Mar or earlier of 3,000')
  })
})

const stopped = (name: string, readThrough: string | null): HistoryStream => ({
  ...stream('failed', 10),
  repository: `o/${name}`,
  readThrough
})

describe('historyGaps', () => {
  it('places repositories that read nothing first, then the others newest stop first', () => {
    const { unread, dated } = historyGaps([
      stopped('march', '2026-03-01T00:00:00Z'),
      stopped('never', null),
      stopped('june', '2026-06-01T00:00:00Z')
    ])

    expect([unread.map((each) => each.repository), dated.map((each) => each.repository)]).toEqual([
      ['o/never'],
      ['o/june', 'o/march']
    ])
  })
})
