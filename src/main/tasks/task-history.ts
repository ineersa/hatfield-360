import type { Task } from '../../shared/task-board-api'
import {
  HISTORY_PAGE,
  HISTORY_WINDOW,
  type HistoryRow,
  historyOrder
} from '../../shared/task-history-api'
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
  /**
   * Rows read newer than a full window's newest, counted for Back to newest rather than held:
   * the window only moves further back, so they could never show in it.
   */
  above: number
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
  seen: new Set(),
  above: 0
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
  stream.total = Math.max(page.total, stream.shown + stream.held.length + stream.above)
  // A page of issues all read before moves nowhere, whatever its cursor says, last page or not.
  if (page.tasks.length > 0 && fresh === 0) {
    failHistoryStream(stream, NO_PROGRESS)
    return
  }
  if (!page.hasNextPage) {
    stream.state = 'complete'
    stream.cursor = null
    return
  }
  const next = page.endCursor
  if (next === null || next === '' || stream.cursors.has(next) || page.nodes === 0) {
    failHistoryStream(stream, NO_PROGRESS)
    return
  }
  // Rows wait while they share the update time still being read; that wait is bounded.
  const tied = stream.held.filter((task) => Date.parse(task.updatedAt) === stream.readMs).length
  if (tied > HISTORY_HELD_MAX) {
    failHistoryStream(stream, TOO_MANY_HELD)
    return
  }
  stream.cursors.add(next)
  stream.cursor = next
}

/**
 * The rows shown, as main keeps them: newest updated first, at most HISTORY_WINDOW. It only moves
 * further back: once full, a row is added only by letting go of the newest, and only of one shown
 * before; a row newer than the newest shown is left for Back to newest.
 */
export type HistoryWindow = { rows: HistoryRow[]; trimmed: boolean }

export const newHistoryWindow = (): HistoryWindow => ({ rows: [], trimmed: false })

const historyRowKey = (row: HistoryRow): string => `${row.repository}#${row.task.number}`

/** What a release did to the window, and what it left held that could show. */
export type HistoryRelease = {
  added: HistoryRow[]
  evicted: HistoryRow[]
  /** Rows that could show but wait for the next step: the step's or the window's room ran out. */
  pending: number
  /** Rows newer than a full window's newest, over all streams so far: Back to newest shows them. */
  above: number
}

/** Where `row` goes among rows in historyOrder. */
function insertionPoint(rows: readonly HistoryRow[], row: HistoryRow): number {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = (low + high) >> 1
    const at = rows[middle]
    if (at !== undefined && historyOrder(at, row) < 0) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * Moves at most `limit` rows that can be shown now from the streams into the window, newest first.
 * A row shows once it is newer than the oldest time read of every repository still unread past it,
 * so no later page can place a row above it; equal times wait, as GitHub's order among them isn't
 * known. A failed repository no longer holds the others back. Nothing taken from the streams is
 * lost: a row the limit or the window has no room for stays held, counted as pending or above,
 * and a row added in this step (`fresh`) is never let go in it.
 */
export function releaseHistoryRows(
  streams: readonly HistoryStreamState[],
  window: HistoryWindow,
  limit: number,
  fresh: ReadonlySet<string> = new Set()
): HistoryRelease {
  let threshold = -Infinity
  for (const stream of streams) {
    if (stream.state !== 'more') continue
    if (stream.readMs === null)
      return {
        added: [],
        evicted: [],
        pending: 0,
        above: streams.reduce((sum, each) => sum + each.above, 0)
      }
    threshold = Math.max(threshold, stream.readMs)
  }
  const candidates = streams
    .flatMap((stream) =>
      stream.held.flatMap((task) =>
        Date.parse(task.updatedAt) > threshold
          ? [{ stream, row: { repository: stream.repository, task } }]
          : []
      )
    )
    .toSorted((a, b) => historyOrder(a.row, b.row))
  const added: HistoryRow[] = []
  const evicted: HistoryRow[] = []
  const taken = new Set<Task>()
  const passed = new Set<Task>()
  let index = 0
  for (; index < candidates.length && added.length < limit; index++) {
    const candidate = candidates[index]
    if (candidate === undefined) break
    if (window.rows.length >= HISTORY_WINDOW) {
      const newest = window.rows[0]
      if (newest === undefined) break
      if (historyOrder(candidate.row, newest) < 0) {
        // Not held: held rows newer than every time read would hold back the reads past them.
        passed.add(candidate.row.task)
        candidate.stream.above++
        continue
      }
      // Never let go of a row the renderer hasn't been sent yet.
      if (fresh.has(historyRowKey(newest)) || added.includes(newest)) break
      window.rows.shift()
      window.trimmed = true
      evicted.push(newest)
    }
    window.rows.splice(insertionPoint(window.rows, candidate.row), 0, candidate.row)
    added.push(candidate.row)
    taken.add(candidate.row.task)
  }
  for (const stream of streams) {
    const kept = stream.held.filter((task) => !taken.has(task) && !passed.has(task))
    stream.shown += stream.held.filter((task) => taken.has(task)).length
    stream.held = kept
  }
  const above = streams.reduce((sum, stream) => sum + stream.above, 0)
  return { added, evicted, pending: candidates.length - index, above }
}

/** At most this many repositories are read at once. */
const HISTORY_READS = 4

/** Pages one step reads: per repository, and in all. */
const HISTORY_STEP_PAGES = { stream: 4, total: 16 } as const

/** Rows one step after the first shows at most: what its pages can hold. */
export const HISTORY_STEP_ROWS = HISTORY_STEP_PAGES.total * HISTORY_PAGE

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

/** What one step showed: the release's, summed over its rounds. */
export type HistoryStepResult = HistoryRelease & { cancelled: boolean }

/**
 * One bounded step of History. It first shows rows already read that can show, up to `limit`;
 * only when none wait does it read, round by round, the repositories historyReadTargets names,
 * until `enough` says the rows shown suffice, the step's pages or `limit` are spent, or it is
 * cancelled. With `firstPages` it reads the first page of every repository not read yet,
 * HISTORY_READS at a time: no row can show before each one was read once. With `read: false` it
 * reads nothing. Null when a read said to start over.
 */
export async function runHistoryStep(
  streams: readonly HistoryStreamState[],
  window: HistoryWindow,
  readRound: (streams: readonly HistoryStreamState[]) => Promise<HistoryRead[]>,
  options: {
    firstPages: boolean
    enough: (rows: readonly HistoryRow[]) => boolean
    limit: number
    read?: boolean
  },
  cancelled: () => boolean
): Promise<HistoryStepResult | null> {
  const use: HistoryStepUse = { pages: new Map(), total: 0 }
  const added: HistoryRow[] = []
  const evicted: HistoryRow[] = []
  const fresh = new Set<string>()
  let last: HistoryRelease = { added: [], evicted: [], pending: 0, above: 0 }
  const release = (): void => {
    last = releaseHistoryRows(streams, window, options.limit - added.length, fresh)
    for (const row of last.added) fresh.add(historyRowKey(row))
    added.push(...last.added)
    evicted.push(...last.evicted)
  }
  release()
  while (
    options.read !== false &&
    !cancelled() &&
    last.pending === 0 &&
    added.length < options.limit &&
    !options.enough(added)
  ) {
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
    const results = await readRound(targets)
    if (results.includes('reset')) return null
    targets.forEach((stream, index) => {
      const result = results[index]
      use.pages.set(stream.repository, (use.pages.get(stream.repository) ?? 0) + 1)
      use.total++
      if (result === undefined || result === 'reset') return
      if ('problem' in result) failHistoryStream(stream, result)
      else applyHistoryPage(stream, result)
    })
    release()
  }
  return { added, evicted, pending: last.pending, above: last.above, cancelled: cancelled() }
}
