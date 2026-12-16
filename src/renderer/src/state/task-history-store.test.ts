import { describe, expect, it } from 'vitest'
import { HISTORY_WINDOW, type HistoryRow } from '../../../shared/task-history-api'
import { withHistoryRows } from './task-history-store'

const row = (repository: string, number: number, minute: number): HistoryRow => ({
  repository,
  task: {
    number,
    title: `Task ${number}`,
    body: '',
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
    const { rows } = withHistoryRows(
      withHistoryRows([], [row('o/a', 3, 30), row('o/a', 1, 10)]).rows,
      [row('o/b', 2, 20), row('o/a', 3, 30)]
    )

    expect(rows.map((each) => each.key)).toEqual(['o/a#3', 'o/b#2', 'o/a#1'])
  })

  it('lets the newest rows go past the window, keeping the oldest read', () => {
    const many = Array.from({ length: HISTORY_WINDOW + 1 }, (_, index) =>
      row('o/a', index + 1, index)
    )
    const { rows, trimmed } = withHistoryRows([], many)

    expect([rows.length, rows[0]?.key, rows.at(-1)?.key, trimmed]).toEqual([
      HISTORY_WINDOW,
      `o/a#${HISTORY_WINDOW}`,
      'o/a#1',
      true
    ])
  })
})
