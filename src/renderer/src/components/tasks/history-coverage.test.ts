import { describe, expect, it } from 'vitest'
import type { HistoryStream } from '../../../../shared/task-history-api'
import { coverageText, historyCoverage } from './history-coverage'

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

  it('names where the list starts once newer rows were let go', () => {
    const coverage = historyCoverage([stream('complete', 3000)], 2000, '2026-03-04T10:00:00Z')

    expect(coverageText(coverage, '', 0, NOW)).toBe('2,000 updated 4 Mar or earlier of 3,000')
  })
})
