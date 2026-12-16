import type { HistoryStream } from '../../../../shared/task-history-api'

/** How much of the scope's completed tasks History has shown, and whether that is all of them. */
export type HistoryCoverage = {
  shown: number
  total: number
  /**
   * Every completed task in scope is shown: each repository read to its end, none failed, none
   * left out or changed meanwhile, none let go. Reading to the end alone isn't enough.
   */
  complete: boolean
  /** Some repository has older completed tasks to read, or rows read wait to show. */
  more: boolean
  /** Repositories whose reading stopped on a failure. */
  failed: number
  /** Repositories in scope the board couldn't confirm: History read none of their tasks. */
  unread: number
  /** Rows read newer than the full list's newest: Back to newest shows them. */
  above: number
  /** Read but not shown: left out (no longer DONE, unreadable) or changed while read. */
  omitted: number
  /** The list starts at this update time: newer rows were let go. */
  trimmed: string | null
}

export function historyCoverage(
  streams: readonly HistoryStream[],
  shown: number,
  trimmed: string | null,
  waiting: { pending: number; above: number; unread: number } = { pending: 0, above: 0, unread: 0 }
): HistoryCoverage {
  const { pending, above, unread } = waiting
  const total = streams.reduce((sum, stream) => sum + stream.total, 0)
  const omitted = streams.reduce((sum, stream) => sum + stream.dropped + stream.changed, 0)
  const failed = streams.filter((stream) => stream.state === 'failed').length
  return {
    shown,
    total,
    complete:
      trimmed === null &&
      omitted === 0 &&
      pending === 0 &&
      above === 0 &&
      unread === 0 &&
      shown >= total &&
      streams.every((stream) => stream.state === 'complete'),
    more: pending > 0 || streams.some((stream) => stream.state === 'more'),
    failed,
    unread,
    above,
    omitted,
    trimmed
  }
}

const count = (value: number): string => value.toLocaleString('en-US')

/** A day as the list names it: `3 Dec`, with the year when it isn't this one. */
export function historyDay(iso: string, now = Date.now()): string {
  const date = new Date(iso)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  })
}

/**
 * What the list covers, in words: a count of all completed tasks only once every one is shown;
 * otherwise how many were looked at, and what wasn't, so a search that found nothing in them never
 * reads as nothing at all.
 */
export function coverageText(
  coverage: HistoryCoverage,
  query: string,
  matches: number,
  now = Date.now()
): string {
  const { shown, total, complete, trimmed, failed, omitted, unread, above } = coverage
  const words = query.trim()
  if (complete) {
    if (words === '') return `${count(total)} completed`
    return matches === 0
      ? `No completed task matches “${words}”`
      : `${count(matches)} ${matches === 1 ? 'match' : 'matches'}`
  }
  const unreadText = `${unread} ${unread === 1 ? 'project' : 'projects'} not read`
  // Nothing read at all: only what wasn't is worth saying.
  if (total === 0 && shown === 0 && unread > 0 && failed === 0) return unreadText
  const looked = `${count(shown)} ${trimmed === null ? 'newest updated' : `updated ${historyDay(trimmed, now)} or earlier`} of ${count(total)}`
  const found =
    words === ''
      ? looked
      : `${matches === 0 ? 'No' : count(matches)} ${matches === 1 ? 'match' : 'matches'} in the ${looked}`
  const gaps = [
    unread === 0 ? null : unreadText,
    failed === 0 ? null : `${failed} ${failed === 1 ? 'project' : 'projects'} not read further`,
    omitted === 0 ? null : `${count(omitted)} not shown`,
    above === 0 ? null : `${count(above)} newer not shown`
  ].filter((part) => part !== null)
  return [found, ...gaps].join(' · ')
}

/**
 * Failed repositories as the list places them: those that read nothing first, the others newest
 * stop first, each to go where its reading stopped.
 */
export function historyGaps(failed: readonly HistoryStream[]): {
  unread: HistoryStream[]
  dated: (HistoryStream & { readThrough: string })[]
} {
  const dated = failed.flatMap((stream) =>
    stream.readThrough !== null && !Number.isNaN(Date.parse(stream.readThrough))
      ? [{ ...stream, readThrough: stream.readThrough }]
      : []
  )
  return {
    unread: failed.filter((stream) => !dated.some((each) => each.repository === stream.repository)),
    dated: dated.toSorted((a, b) => Date.parse(b.readThrough) - Date.parse(a.readThrough))
  }
}
