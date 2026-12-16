import type { Task } from '../../shared/task-board-api'
import { type HistoryRow, historyOrder } from '../../shared/task-history-api'
import type { WorkflowProblem } from './task-workflow'

/** One repository's completed tasks being read, newest updated first, page by page. */
export type HistoryStreamState = {
  repository: string
  /** Where the next page starts; null before the first. */
  cursor: string | null
  /** Every cursor GitHub has given: one given twice means paging went round. */
  cursors: Set<string>
  /** The oldest update time read, in ms; null before the first page. */
  readMs: number | null
  state: 'more' | 'complete' | 'failed'
  problem: WorkflowProblem | null
  total: number
  shown: number
  dropped: number
  changed: number
  /** Read but not shown yet: a repository still unread past them could hold newer ones. */
  held: Task[]
  /** Issue numbers read: a number read again is a duplicate. */
  seen: Set<number>
}

/** One page of a repository's DONE issues as read: `tasks` are those in a form to show and still DONE. */
export type HistoryPage = {
  tasks: Task[]
  /** Issues the page held, shown or not. */
  nodes: number
  /** The oldest update time (ms) of the issues the page held, shown or not; null with none. */
  oldest: number | null
  total: number
  hasNextPage: boolean
  endCursor: string | null
}

export const newHistoryStream = (repository: string): HistoryStreamState => ({
  repository,
  cursor: null,
  cursors: new Set(),
  readMs: null,
  state: 'more',
  problem: null,
  total: 0,
  shown: 0,
  dropped: 0,
  changed: 0,
  held: [],
  seen: new Set()
})

export function failHistoryStream(stream: HistoryStreamState, problem: WorkflowProblem): void {
  stream.state = 'failed'
  stream.problem = problem
}

/** A failed repository read again from where it stopped. */
export function retryHistoryStream(stream: HistoryStreamState): void {
  if (stream.state !== 'failed') return
  stream.state = 'more'
  stream.problem = null
}

/** The most rows a repository holds back unshown, waiting to be placed in order. */
export const HISTORY_HELD_MAX = 1000

const TOO_MANY_HELD: WorkflowProblem = {
  problem: 'failed',
  message: 'Too many of its tasks share update times to place them in order.'
}

const NO_PROGRESS: WorkflowProblem = {
  problem: 'failed',
  message: 'GitHub’s paging didn’t move on.'
}

/**
 * Takes a page into the stream. An issue already read is a duplicate and goes; one updated after
 * issues the stream read before it changed while History read and is counted, not placed. A page
 * that says there is more but gives no new cursor, or nothing at all, fails the stream: it is
 * never taken as the end.
 */
export function applyHistoryPage(stream: HistoryStreamState, page: HistoryPage): void {
  const before = stream.readMs
  let oldest = before
  let fresh = 0
  for (const task of page.tasks) {
    if (stream.seen.has(task.number)) continue
    fresh++
    stream.seen.add(task.number)
    const updated = Date.parse(task.updatedAt)
    if (before !== null && updated > before) {
      stream.changed++
      continue
    }
    stream.held.push(task)
    oldest = oldest === null ? updated : Math.min(oldest, updated)
  }
  // Issues read but left out were read too: the stream is read past them all the same.
  if (page.oldest !== null && (before === null || page.oldest <= before))
    oldest = oldest === null ? page.oldest : Math.min(oldest, page.oldest)
  stream.readMs = oldest
  stream.dropped += page.nodes - page.tasks.length
  stream.total = Math.max(page.total, stream.shown + stream.held.length)
  if (!page.hasNextPage) {
    stream.state = 'complete'
    stream.cursor = null
    return
  }
  const next = page.endCursor
  // A page of issues all read before moves nowhere, whatever its cursor says.
  const repeated = page.tasks.length > 0 && fresh === 0
  if (next === null || next === '' || stream.cursors.has(next) || page.nodes === 0 || repeated) {
    failHistoryStream(stream, NO_PROGRESS)
    return
  }
  // Rows wait while they share an update time with what is still unread; that wait is bounded.
  if (stream.held.length > HISTORY_HELD_MAX) {
    failHistoryStream(stream, TOO_MANY_HELD)
    return
  }
  stream.cursors.add(next)
  stream.cursor = next
}

/**
 * The rows that can be shown now, newest updated first, taken from the streams. A row shows once
 * it is newer than the oldest time read of every repository still unread past it, so no later
 * page can place a row above it; equal times wait, as GitHub's order among them isn't known. A
 * failed repository no longer holds the others back.
 */
export function releaseHistoryRows(streams: readonly HistoryStreamState[]): HistoryRow[] {
  let threshold = -Infinity
  for (const stream of streams) {
    if (stream.state !== 'more') continue
    if (stream.readMs === null) return []
    threshold = Math.max(threshold, stream.readMs)
  }
  const rows: HistoryRow[] = []
  for (const stream of streams) {
    const kept: Task[] = []
    for (const task of stream.held) {
      if (Date.parse(task.updatedAt) > threshold) rows.push({ repository: stream.repository, task })
      else kept.push(task)
    }
    stream.shown += stream.held.length - kept.length
    stream.held = kept
  }
  return rows.toSorted(historyOrder)
}

/** At most this many repositories are read at once. */
const HISTORY_READS = 4

/** Pages one step reads: per repository, and in all. */
const HISTORY_STEP_PAGES = { stream: 4, total: 16 } as const

/** Pages read so far in a step: per repository, and in all. */
export type HistoryStepUse = { pages: Map<string, number>; total: number }

/**
 * Which repositories the step reads next, at most HISTORY_READS: those not read yet, and those
 * read no further back than the newest row held, which it waits on; with none held, the one read
 * least far back. None once the step's pages are spent.
 */
export function historyReadTargets(
  streams: readonly HistoryStreamState[],
  use: HistoryStepUse
): string[] {
  const room = HISTORY_STEP_PAGES.total - use.total
  if (room <= 0) return []
  const open = streams.filter(
    (stream) =>
      stream.state === 'more' && (use.pages.get(stream.repository) ?? 0) < HISTORY_STEP_PAGES.stream
  )
  const held = streams.flatMap((stream) => stream.held.map((task) => Date.parse(task.updatedAt)))
  const read = open.flatMap((stream) => (stream.readMs === null ? [] : [stream.readMs]))
  const level = held.length > 0 ? Math.max(...held) : read.length > 0 ? Math.max(...read) : null
  return open
    .filter((stream) => stream.readMs === null || (level !== null && stream.readMs >= level))
    .toSorted((a, b) => (a.repository < b.repository ? -1 : a.repository > b.repository ? 1 : 0))
    .slice(0, Math.min(HISTORY_READS, room))
    .map((stream) => stream.repository)
}

/** What reading a repository's next page gave: a page, why it couldn't, or that History must start over. */
export type HistoryRead = HistoryPage | WorkflowProblem | 'reset'

/**
 * One bounded step of History: reads the repositories historyReadTargets names, round by round,
 * until `enough` says the rows shown suffice, the step's pages are spent or it is cancelled. With
 * `firstPages` it reads the first page of every repository not read yet, HISTORY_READS at a time:
 * no row can show before each one was read once. Null when a read said to start over.
 */
export async function runHistoryStep(
  streams: readonly HistoryStreamState[],
  read: (stream: HistoryStreamState) => Promise<HistoryRead>,
  options: { firstPages: boolean; enough: (rows: readonly HistoryRow[]) => boolean },
  cancelled: () => boolean
): Promise<{ rows: HistoryRow[]; cancelled: boolean } | null> {
  const use: HistoryStepUse = { pages: new Map(), total: 0 }
  const rows: HistoryRow[] = []
  while (!cancelled()) {
    const byId = new Map(streams.map((stream) => [stream.repository, stream]))
    const targets = options.firstPages
      ? streams
          .filter((stream) => stream.state === 'more' && !use.pages.has(stream.repository))
          .filter((stream) => stream.cursor === null && stream.readMs === null)
          .slice(0, HISTORY_READS)
      : historyReadTargets(streams, use).flatMap((id) => {
          const stream = byId.get(id)
          return stream === undefined ? [] : [stream]
        })
    if (targets.length === 0) break
    const results = await Promise.all(targets.map(read))
    if (results.includes('reset')) return null
    targets.forEach((stream, index) => {
      const result = results[index]
      use.pages.set(stream.repository, (use.pages.get(stream.repository) ?? 0) + 1)
      use.total++
      if (result === undefined || result === 'reset') return
      if ('problem' in result) failHistoryStream(stream, result)
      else applyHistoryPage(stream, result)
    })
    rows.push(...releaseHistoryRows(streams))
    if (options.enough(rows)) break
  }
  return { rows, cancelled: cancelled() }
}
