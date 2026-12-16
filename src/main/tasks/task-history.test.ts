import { describe, expect, it } from 'vitest'
import type { Task } from '../../shared/task-board-api'
import { HISTORY_WINDOW, type HistoryRow } from '../../shared/task-history-api'
import {
  applyHistoryPage,
  failHistoryStream,
  HISTORY_HELD_MAX,
  HISTORY_STEP_ROWS,
  type HistoryPage,
  historyReadTargets,
  type HistoryStreamState,
  newHistoryStream,
  newHistoryWindow,
  releaseHistoryRows,
  retryHistoryStream
} from './task-history'

const task = (number: number, updatedAt: string): Task => ({
  number,
  title: `Task ${number}`,
  excerpt: '',
  url: `https://github.com/o/r/issues/${number}`,
  closed: true,
  updatedAt,
  stage: 'DONE',
  author: null,
  assignees: [],
  pullRequests: [],
  branches: []
})

const page = (tasks: Task[], endCursor: string | null, total = 99): HistoryPage => ({
  tasks,
  nodes: tasks.length,
  oldest: tasks.length === 0 ? null : Math.min(...tasks.map((each) => Date.parse(each.updatedAt))),
  total,
  hasNextPage: endCursor !== null,
  endCursor
})

const shown = (rows: readonly HistoryRow[]): string[] =>
  rows.map((row) => `${row.repository}#${row.task.number}`)

/** Every row that can show, into a window with room for all of them. */
const releaseAll = (streams: readonly HistoryStreamState[]): HistoryRow[] =>
  releaseHistoryRows(streams, newHistoryWindow(), Number.POSITIVE_INFINITY).added

const day = (date: number): string => `2026-03-${String(date).padStart(2, '0')}T12:00:00Z`

describe('releaseHistoryRows', () => {
  it('interleaves a busy repository paged several times with a quiet one, never placing a row above one shown', () => {
    const busy = newHistoryStream('o/busy')
    const quiet = newHistoryStream('o/quiet')
    const streams = [busy, quiet]
    applyHistoryPage(busy, page([task(30, day(30)), task(29, day(29))], 'b1'))
    applyHistoryPage(quiet, page([task(5, day(28)), task(4, day(3))], 'q1'))
    const first = releaseAll(streams)
    applyHistoryPage(busy, page([task(27, day(27)), task(26, day(26))], 'b2'))
    const second = releaseAll(streams)
    applyHistoryPage(busy, page([task(25, day(25))], null))
    const third = releaseAll(streams)
    applyHistoryPage(quiet, page([], null))
    const last = releaseAll(streams)

    expect(shown(first)).toEqual(['o/busy#30'])
    expect(shown(second)).toEqual(['o/busy#29', 'o/quiet#5', 'o/busy#27'])
    expect(shown(third)).toEqual(['o/busy#26', 'o/busy#25'])
    expect(shown(last)).toEqual(['o/quiet#4'])
    expect([busy.shown, quiet.shown]).toEqual([5, 2])
  })

  it('holds a row while another repository still unread could hold one as new, then orders equal times by repository and number', () => {
    const a = newHistoryStream('o/a')
    const b = newHistoryStream('o/b')
    applyHistoryPage(a, page([task(2, day(10)), task(9, day(10))], null))
    expect(releaseAll([a, b])).toEqual([])
    applyHistoryPage(b, page([task(7, day(10))], 'b1'))
    // b may still hold another issue updated at the same time.
    expect(releaseAll([a, b])).toEqual([])
    applyHistoryPage(b, page([], null))

    expect(shown(releaseAll([a, b]))).toEqual(['o/a#9', 'o/a#2', 'o/b#7'])
  })

  it('lets the others go on past a failed repository, which holds its place again once retried', () => {
    const failing = newHistoryStream('o/failing')
    const other = newHistoryStream('o/other')
    applyHistoryPage(failing, page([task(1, day(20))], 'f1'))
    applyHistoryPage(other, page([task(8, day(25)), task(7, day(10))], 'o1'))
    expect(shown(releaseAll([failing, other]))).toEqual(['o/other#8'])
    failHistoryStream(failing, { problem: 'unavailable', message: 'GitHub didn’t answer in time.' })

    expect(shown(releaseAll([failing, other]))).toEqual(['o/failing#1'])
    retryHistoryStream(failing)
    applyHistoryPage(failing, page([task(0, day(5))], 'f2'))
    // Its next page reached day 5: the other's day 10 row may show, its own day 5 row waits.
    expect(shown(releaseAll([failing, other]))).toEqual([])
    expect(failing.state).toBe('more')
  })
})

describe('applyHistoryPage', () => {
  it('drops an issue read again, and counts one updated since the repository was read past it', () => {
    const stream = newHistoryStream('o/r')
    applyHistoryPage(stream, page([task(3, day(20)), task(2, day(18))], 'c1'))
    // #2 shifted onto the next page; #1 was edited meanwhile and jumped ahead of what was read.
    applyHistoryPage(stream, page([task(2, day(18)), task(1, day(29)), task(0, day(15))], 'c2'))

    expect(stream.held.map((each) => each.number)).toEqual([3, 2, 0])
    expect(stream.changed).toBe(1)
    expect(stream.readMs).toBe(Date.parse(day(15)))
  })

  it('counts issues read but not shown as dropped', () => {
    const stream = newHistoryStream('o/r')
    applyHistoryPage(stream, { ...page([task(3, day(20))], 'c1'), nodes: 3 })

    expect(stream.dropped).toBe(2)
  })

  it('reads past issues left out, so a page of them holds no other repository back', () => {
    const moved = newHistoryStream('o/moved')
    const other = read('o/other', [task(8, day(25)), task(7, day(10))], 'o1')
    applyHistoryPage(moved, { ...page([], 'm1'), nodes: 50, oldest: Date.parse(day(20)) })

    expect([moved.state, moved.readMs, moved.dropped]).toEqual(['more', Date.parse(day(20)), 50])
    expect(shown(releaseAll([moved, other]))).toEqual(['o/other#8'])
  })

  it('fails, rather than ends, on a last page of issues all read before', () => {
    const stream = newHistoryStream('o/r')
    applyHistoryPage(stream, page([task(3, day(20)), task(2, day(19))], 'c1'))
    applyHistoryPage(stream, page([task(2, day(19))], null))

    expect(stream.state).toBe('failed')
  })

  it('fails, rather than ends, on a page that says there is more without a new cursor', () => {
    const repeated = newHistoryStream('o/repeated')
    applyHistoryPage(repeated, page([task(3, day(20))], 'c1'))
    applyHistoryPage(repeated, page([task(2, day(19))], 'c1'))
    const missing = newHistoryStream('o/missing')
    applyHistoryPage(missing, { ...page([task(3, day(20))], null), hasNextPage: true })
    const empty = newHistoryStream('o/empty')
    applyHistoryPage(empty, page([], 'c1'))

    expect([repeated.state, missing.state, empty.state]).toEqual(['failed', 'failed', 'failed'])
  })

  it('fails on a page of issues all read before, even with a new cursor', () => {
    const stream = newHistoryStream('o/r')
    applyHistoryPage(stream, page([task(3, day(20)), task(2, day(19))], 'c1'))
    applyHistoryPage(stream, page([task(3, day(20)), task(2, day(19))], 'c2'))

    expect(stream.state).toBe('failed')
  })

  it('stops holding rows back once too many share update times, letting them show', () => {
    const stream = newHistoryStream('o/r')
    const other = newHistoryStream('o/other')
    applyHistoryPage(other, page([task(1, day(10))], 'o1'))
    // Everything updated at once: none can show while o/other is read only through the same time.
    const tied = Array.from({ length: HISTORY_HELD_MAX + 1 }, (_, index) =>
      task(index + 2, day(10))
    )
    applyHistoryPage(stream, page(tied, 'c1'))

    expect(stream.state).toBe('failed')
    expect(releaseAll([stream, other])).toEqual([])
    applyHistoryPage(other, page([], null))
    expect(releaseAll([stream, other])).toHaveLength(HISTORY_HELD_MAX + 2)
  })

  it('ends a repository whose page has no next', () => {
    const stream = newHistoryStream('o/r')
    applyHistoryPage(stream, page([task(3, day(20))], null, 1))

    expect([stream.state, stream.total]).toEqual(['complete', 1])
  })
})

const read = (id: string, tasks: Task[], cursor: string): HistoryStreamState => {
  const stream = newHistoryStream(id)
  applyHistoryPage(stream, page(tasks, cursor))
  return stream
}

describe('historyReadTargets', () => {
  it('reads at most four repositories at once, unread ones first', () => {
    const streams = ['o/a', 'o/b', 'o/c', 'o/d', 'o/e'].map(newHistoryStream)

    expect(historyReadTargets(streams, { pages: new Map(), total: 0 })).toEqual([
      'o/a',
      'o/b',
      'o/c',
      'o/d'
    ])
  })

  it('reads only the repositories holding back the newest row not shown', () => {
    const streams = [
      read('o/a', [task(9, day(28)), task(8, day(25))], 'a1'),
      read('o/b', [task(5, day(27)), task(4, day(26))], 'b1'),
      read('o/c', [task(1, day(2))], 'c1')
    ]
    expect(shown(releaseAll(streams))).toEqual(['o/a#9', 'o/b#5'])

    // b#4 waits only on b, read through the same time; a and c are read past it.
    expect(historyReadTargets(streams, { pages: new Map(), total: 0 })).toEqual(['o/b'])
  })

  it('stops a step at four pages of a repository and sixteen in all', () => {
    const streams = [read('o/a', [task(1, day(2))], 'a1'), read('o/b', [task(2, day(3))], 'b1')]

    expect(
      historyReadTargets(streams, {
        pages: new Map([
          ['o/a', 4],
          ['o/b', 1]
        ]),
        total: 5
      })
    ).toEqual(['o/b'])
    expect(historyReadTargets(streams, { pages: new Map(), total: 16 })).toEqual([])
  })
})

/** 41 repositories of 50 completed tasks each, all read to their last page: 2,050 rows. */
function wideScope(): HistoryStreamState[] {
  const base = Date.parse('2026-12-01T00:00:00Z')
  return Array.from({ length: 41 }, (_each, repository) => {
    const stream = newHistoryStream(`o/r${String(repository).padStart(2, '0')}`)
    const tasks = Array.from({ length: 50 }, (_task, index) =>
      task(index + 1, new Date(base - (index * 41 + repository) * 60_000).toISOString())
    )
    applyHistoryPage(stream, page(tasks, null))
    return stream
  })
}

describe('the History window', () => {
  it('shows the newest 2,000 first and every other row on continuing, each once', () => {
    const streams = wideScope()
    const window = newHistoryWindow()

    const open = releaseHistoryRows(streams, window, HISTORY_WINDOW)
    expect(open.added).toHaveLength(HISTORY_WINDOW)
    expect(shown(open.added.slice(0, 2))).toEqual(['o/r00#1', 'o/r01#1'])
    expect([open.evicted.length, open.pending, open.above, window.trimmed]).toEqual([
      0,
      50,
      0,
      false
    ])

    // Continuing shows the 50 still held, letting the 50 newest go.
    const older = releaseHistoryRows(streams, window, HISTORY_STEP_ROWS)
    expect([older.added.length, older.pending, window.rows.length]).toEqual([50, 0, HISTORY_WINDOW])
    expect(shown(older.evicted)).toEqual(shown(open.added.slice(0, 50)))
    expect(shown(older.added).at(-1)).toBe('o/r40#50')
    expect(window.trimmed).toBe(true)

    const all = shown([...open.added, ...older.added])
    expect(new Set(all).size).toBe(41 * 50)
    expect(releaseHistoryRows(streams, window, HISTORY_STEP_ROWS).added).toEqual([])
    // Back to newest starts over: the newest show first again.
    expect(
      shown(releaseHistoryRows(wideScope(), newHistoryWindow(), HISTORY_WINDOW).added)[0]
    ).toBe('o/r00#1')
  })

  it('counts rows newer than a full window for Back to newest, and reads on past them after a Retry', () => {
    // 41 repositories read to their end and a 42nd that failed before its first page.
    const streams = wideScope()
    const late = newHistoryStream('o/late')
    failHistoryStream(late, { problem: 'unavailable', message: 'gh did not answer.' })
    const all = [...streams, late]
    const window = newHistoryWindow()
    releaseHistoryRows(all, window, HISTORY_WINDOW)
    releaseHistoryRows(all, window, HISTORY_STEP_ROWS)
    expect(window.rows).toHaveLength(HISTORY_WINDOW)

    // Retried, its first page is 50 tasks newer than all the full window shows, of 100.
    retryHistoryStream(late)
    const newer = Array.from({ length: 50 }, (_each, index) =>
      task(
        1000 + index,
        new Date(Date.parse('2026-12-10T00:00:00Z') - index * 60_000).toISOString()
      )
    )
    applyHistoryPage(late, page(newer, 'l1', 100))
    const release = releaseHistoryRows(all, window, HISTORY_STEP_ROWS)

    // The one at the time read through waits for the next page; the rest are counted, not held.
    expect([release.added.length, release.above, release.pending, late.held.length]).toEqual([
      0, 49, 0, 1
    ])
    expect(historyReadTargets(all, { pages: new Map(), total: 0 })).toEqual(['o/late'])
  })
})
