import { randomUUID } from 'node:crypto'
import { isPlainObject } from '../../shared/plain-object'
import type { TaskDetailsResult } from '../../shared/task-board-api'
import {
  HISTORY_QUERY_MAX,
  HISTORY_REPOSITORIES_MAX,
  HISTORY_WINDOW,
  type HistoryAnswer,
  type HistoryDetailsRequest,
  type HistoryListing,
  historyMatcher,
  type HistoryRequest,
  type HistoryRow,
  type HistoryScope,
  type HistoryStream
} from '../../shared/task-history-api'
import {
  failHistoryStream,
  HISTORY_STEP_ROWS,
  type HistoryRead,
  type HistoryStreamState,
  type HistoryWindow,
  newHistoryStream,
  newHistoryWindow,
  retryHistoryStream,
  runHistoryStep
} from './task-history'
import type { WorkflowProblem } from './task-workflow'

/** A repository History may read, as confirmed for the signed-in account now. */
export type HistorySource = {
  repository: string
  name: string
  projects: string[]
  viewer: string
  /** The workflow field's configured name. */
  field: string
  /** The board confirmation (its opaque token) History was opened under. */
  confirmation: string
}

/** How History reaches GitHub: only through the board's confirmed, still-current repositories. */
export type HistorySources = {
  /**
   * The repositories in scope of those the board shows listed, each under the very confirmation
   * it shows and still named by its folder or pin; null when any of them no longer is.
   */
  inScope: (
    scope: HistoryScope,
    listings: readonly HistoryListing[]
  ) => Promise<HistorySource[] | null>
  /**
   * One round of next pages, each after its `cursor`: every source is checked against one
   * snapshot of the folders and pins before its page is read, and its answer against the board's
   * confirmation after.
   */
  readRound: (
    reads: readonly { source: HistorySource; cursor: string | null }[]
  ) => Promise<HistoryRead[]>
  /** Whether the repositories are still those confirmed, for the same accounts: checked before rows are shown. */
  stillCurrent: (sources: readonly HistorySource[]) => Promise<boolean>
  /**
   * Confirms a failed repository's account, access and field again before it is read again:
   * `reset` when they are no longer those History was opened under.
   */
  reconfirm: (source: HistorySource) => Promise<'confirmed' | 'reset' | WorkflowProblem>
  /** A completed task's issue body, read only while `holds` (the row is still shown) and the source is still confirmed. */
  readBody: (
    source: HistorySource,
    task: { number: number; updatedAt: string },
    holds: () => boolean
  ) => Promise<TaskDetailsResult>
}

const listingsOf = (value: unknown): HistoryListing[] | null => {
  if (!Array.isArray(value) || value.length > HISTORY_REPOSITORIES_MAX) return null
  const listings: HistoryListing[] = []
  for (const each of value) {
    if (!isPlainObject(each)) return null
    const { id, confirmation } = each
    if (typeof id !== 'string' || id.length > 512) return null
    if (typeof confirmation !== 'string' || confirmation.length > 64) return null
    if (listings.some((listing) => listing.id.toLowerCase() === id.toLowerCase())) return null
    listings.push({ id, confirmation })
  }
  return listings
}

const ISSUE_NUMBER_LIMIT = 2 ** 31 - 1

/** A History details request as the renderer sent it, checked; null when it isn't one. */
export function parseHistoryDetails(value: unknown): HistoryDetailsRequest | null {
  if (!isPlainObject(value)) return null
  const { session, repository, number, updatedAt } = value
  if (typeof session !== 'string' || session.length > 64) return null
  if (typeof repository !== 'string' || repository.length > 512) return null
  if (typeof updatedAt !== 'string' || updatedAt.length > 64) return null
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) return null
  if (number < 1 || number > ISSUE_NUMBER_LIMIT) return null
  return { session, repository, number, updatedAt }
}

/** A History request as the renderer sent it, checked; null when it isn't one. */
export function parseHistoryRequest(value: unknown): HistoryRequest | null {
  if (!isPlainObject(value)) return null
  const { kind } = value
  if (kind === 'open') {
    const scope = value['scope']
    const repositories = listingsOf(value['repositories'])
    if (!isPlainObject(scope) || repositories === null) return null
    if (scope['kind'] === 'workspace' || scope['kind'] === 'tracked')
      return { kind, scope: { kind: scope['kind'] }, repositories }
    const id = scope['id']
    return scope['kind'] === 'repository' && typeof id === 'string' && id.length <= 512
      ? { kind, scope: { kind: 'repository', id }, repositories }
      : null
  }
  const session = value['session']
  if (typeof session !== 'string' || session.length > 64) return null
  if (kind === 'older') {
    const query = value['query']
    // The query only decides when to stop: it never goes to GitHub, a log or a cache.
    return typeof query === 'string' && query.length <= HISTORY_QUERY_MAX
      ? { kind, session, query }
      : null
  }
  if (kind === 'retry') {
    const repository = value['repository']
    return typeof repository === 'string' && repository.length <= 512
      ? { kind, session, repository }
      : null
  }
  return null
}

/** Rows a step shows before it stops: plain, or matching the query. */
const STEP_ROWS = 50
const STEP_MATCHES = 25

const RESET_MESSAGE =
  'The signed-in account, access or task settings changed; History started over.'

type Session = {
  id: string
  sources: HistorySource[]
  streams: HistoryStreamState[]
  busy: boolean
  cancelled: boolean
  /** The rows shown, as the renderer shows them: only their bodies may be read. */
  window: HistoryWindow
}

const NOT_SHOWN = {
  status: 'unavailable',
  message: 'History no longer shows this task. Show History again, then open it.'
} as const

function streamView(stream: HistoryStreamState, source: HistorySource): HistoryStream {
  return {
    repository: source.repository,
    name: source.name,
    projects: source.projects,
    viewer: source.viewer,
    field: source.field,
    shown: stream.shown,
    total: stream.total,
    state: stream.state,
    readThrough: stream.readMs === null ? null : new Date(stream.readMs).toISOString(),
    dropped: stream.dropped,
    changed: stream.changed,
    problem: stream.problem
  }
}

/**
 * One History session per window (`owner`), its cursors kept here: the renderer names a session,
 * never a cursor or a repository outside the confirmed ones. A new open, a close or a change of
 * account, access or settings ends it.
 */
export function historySessions(sources: HistorySources): {
  read: (owner: number, value: unknown) => Promise<HistoryAnswer>
  details: (owner: number, value: unknown) => Promise<TaskDetailsResult>
  cancel: (owner: number, session: unknown) => void
  close: (owner: number) => void
  /** Ends every window's session. */
  closeAll: () => void
} {
  const sessions = new Map<number, Session>()

  const step = async (
    owner: number,
    session: Session,
    options: {
      firstPages: boolean
      enough: (rows: readonly HistoryRow[]) => boolean
      /** The most rows the step shows. */
      limit: number
      /** False to read nothing: only rows already read that can show do. */
      read?: boolean
    }
  ): Promise<HistoryAnswer> => {
    session.busy = true
    const byId = new Map(session.sources.map((source) => [source.repository, source]))
    const current = (): boolean => sessions.get(owner) === session
    const reset = (): HistoryAnswer => {
      // Only this session goes: a newer one opened meanwhile is left alone.
      if (!current()) return { status: 'stale' }
      sessions.delete(owner)
      return { status: 'reset', message: RESET_MESSAGE }
    }
    try {
      const result = await runHistoryStep(
        session.streams,
        session.window,
        (streams) => {
          const reads = streams.flatMap((stream) => {
            const source = byId.get(stream.repository)
            return source === undefined ? [] : [{ source, cursor: stream.cursor }]
          })
          return reads.length === streams.length
            ? sources.readRound(reads)
            : Promise.resolve(['reset' as const])
        },
        options,
        () => session.cancelled || !current()
      )
      if (!current()) return { status: 'stale' }
      if (result === null) return reset()
      // Eligibility may have changed while pages were read: nothing shows unless it still holds.
      const still = await sources.stillCurrent(session.sources)
      if (!current()) return { status: 'stale' }
      if (!still) return reset()
      const newest = session.window.rows[0]
      return {
        status: 'read',
        session: session.id,
        rows: result.added,
        evicted: result.evicted.map((row) => ({
          repository: row.repository,
          number: row.task.number
        })),
        pending: result.pending,
        above: result.above,
        trimmed: session.window.trimmed && newest !== undefined ? newest.task.updatedAt : null,
        streams: session.streams.flatMap((stream) => {
          const source = byId.get(stream.repository)
          return source === undefined ? [] : [streamView(stream, source)]
        }),
        cancelled: result.cancelled
      }
    } catch {
      // What failed could quote anything; the session it left half read goes.
      return reset()
    } finally {
      session.busy = false
    }
  }

  return {
    read: async (owner, value) => {
      const request = parseHistoryRequest(value)
      if (request === null) throw new Error('Not a History request.')
      if (request.kind === 'open') {
        const previous = sessions.get(owner)
        if (previous !== undefined) previous.cancelled = true
        // Taken at once, busy, so a later open or a close supersedes this one while it waits.
        const session: Session = {
          id: randomUUID(),
          sources: [],
          streams: [],
          busy: true,
          cancelled: false,
          window: newHistoryWindow()
        }
        sessions.set(owner, session)
        let inScope: HistorySource[] | null
        try {
          inScope = await sources.inScope(request.scope, request.repositories)
        } catch {
          inScope = null
        }
        if (sessions.get(owner) !== session) return { status: 'stale' }
        if (inScope === null) {
          sessions.delete(owner)
          return { status: 'reset', message: RESET_MESSAGE }
        }
        session.sources = inScope
        session.streams = inScope.map((source) => newHistoryStream(source.repository))
        // The first step fills the window: nothing it read is let go before it was shown.
        return step(owner, session, {
          firstPages: true,
          enough: () => false,
          limit: HISTORY_WINDOW
        })
      }
      const session = sessions.get(owner)
      if (session === undefined || session.id !== request.session || session.busy)
        return { status: 'stale' }
      if (request.kind === 'retry') {
        const stream = session.streams.find((each) => each.repository === request.repository)
        if (stream === undefined) return { status: 'stale' }
        const source = session.sources.find((each) => each.repository === request.repository)
        if (source === undefined || stream.state !== 'failed') return { status: 'stale' }
        // Access is confirmed again, never assumed from before the failure. A cancel from here on
        // holds through the step.
        session.cancelled = false
        session.busy = true
        let confirmed: Awaited<ReturnType<HistorySources['reconfirm']>>
        try {
          confirmed = await sources.reconfirm(source)
        } catch {
          confirmed = 'reset'
        } finally {
          session.busy = false
        }
        if (sessions.get(owner) !== session) return { status: 'stale' }
        if (confirmed === 'reset') {
          sessions.delete(owner)
          return { status: 'reset', message: RESET_MESSAGE }
        }
        if (confirmed !== 'confirmed') {
          failHistoryStream(stream, confirmed)
          return step(owner, session, {
            firstPages: false,
            enough: () => true,
            limit: HISTORY_STEP_ROWS,
            read: false
          })
        }
        retryHistoryStream(stream)
        return step(owner, session, {
          firstPages: false,
          enough: (rows) => rows.length > 0,
          limit: HISTORY_STEP_ROWS,
          read: !session.cancelled
        })
      }
      const matches = historyMatcher(request.query)
      const names = new Map(
        session.sources.map((source) => [source.repository, [source.name, ...source.projects]])
      )
      session.cancelled = false
      return step(owner, session, {
        firstPages: false,
        limit: HISTORY_STEP_ROWS,
        enough: (rows) =>
          matches === null
            ? rows.length >= STEP_ROWS
            : rows.filter((row) => matches(row.task, names.get(row.repository) ?? [])).length >=
              STEP_MATCHES
      })
    },
    details: async (owner, value) => {
      const request = parseHistoryDetails(value)
      if (request === null) throw new Error('Not a History details request.')
      const session = sessions.get(owner)
      const holds = (): boolean =>
        sessions.get(owner) === session &&
        session?.id === request.session &&
        session.window.rows.some(
          (row) =>
            row.repository === request.repository &&
            row.task.number === request.number &&
            row.task.updatedAt === request.updatedAt
        )
      const source = session?.sources.find((each) => each.repository === request.repository)
      if (!holds() || source === undefined) return NOT_SHOWN
      let result: TaskDetailsResult
      try {
        result = await sources.readBody(source, request, holds)
      } catch {
        // What failed could quote anything it read: the answer is in the app's words.
        result = { status: 'failed', message: 'The issue couldn’t be read.' }
      }
      // A session ended or a row let go meanwhile: the answer is no longer the row's.
      return holds() ? result : NOT_SHOWN
    },
    cancel: (owner, session) => {
      const current = sessions.get(owner)
      if (current !== undefined && current.id === session) current.cancelled = true
    },
    close: (owner) => {
      const current = sessions.get(owner)
      if (current !== undefined) current.cancelled = true
      sessions.delete(owner)
    },
    closeAll: () => {
      for (const session of sessions.values()) session.cancelled = true
      sessions.clear()
    }
  }
}
