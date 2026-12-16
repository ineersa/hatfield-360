import { describe, expect, it } from 'vitest'
import { HISTORY_WINDOW, type HistoryRow } from '../../../shared/task-history-api'
import { withHistoryRows } from './task-history-store'

const row = (repository: string, number: number, minute: number): HistoryRow => ({
  repository,
  task: {
    number,
    title: `Task ${number}`,
    excerpt: '',
    url: `https://github.com/${repository}/issues/${number}`,
    closed: true,
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
    stage: 'DONE',
    author: null,
    assignees: [],
    pullRequests: [],
    branches: []
  }
})

describe('withHistoryRows', () => {
  it('places a retried repository’s rows in order among those shown, without repeating one', () => {
    const rows = withHistoryRows(withHistoryRows([], [row('o/a', 3, 30), row('o/a', 1, 10)]), [
      row('o/b', 2, 20),
      row('o/a', 3, 30)
    ])

    expect(rows.map((each) => each.key)).toEqual(['o/a#3', 'o/b#2', 'o/a#1'])
  })

  it('lets go exactly the rows main let go, and nothing on its own', () => {
    const shown = withHistoryRows([], [row('o/a', 3, 30), row('o/a', 2, 20)])
    const many = Array.from({ length: HISTORY_WINDOW }, (_, index) => row('o/b', index + 1, index))

    expect(
      withHistoryRows(shown, [row('o/a', 1, 10)], [{ repository: 'o/a', number: 3 }]).map(
        (each) => each.key
      )
    ).toEqual(['o/a#2', 'o/a#1'])
    expect(withHistoryRows(shown, many)).toHaveLength(HISTORY_WINDOW + 2)
  })
})
