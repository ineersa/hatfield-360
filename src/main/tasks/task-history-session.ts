import { randomUUID } from 'node:crypto'
import { isPlainObject } from '../../shared/plain-object'
import {
  HISTORY_QUERY_MAX,
  type HistoryAnswer,
  historyMatcher,
  type HistoryRequest,
  type HistoryRow,
  type HistoryScope,
  type HistoryStream
} from '../../shared/task-history-api'
import { githubText } from '../github/github-text'
import {
  type HistoryRead,
  type HistoryStreamState,
  newHistoryStream,
  retryHistoryStream,
  runHistoryStep
} from './task-history'

/** A repository History may read, as confirmed for the signed-in account now. */
export type HistorySource = {
  repository: string
  name: string
  projects: string[]
  viewer: string
  /** The workflow field's configured name. */
  field: string
}

/** How History reaches GitHub: only through the board's confirmed, still-current repositories. */
export type HistorySources = {
  /** The repositories in scope, confirmed now; null when the scope names none History may read. */
  inScope: (scope: HistoryScope) => Promise<HistorySource[] | null>
  /** A repository's next page after `cursor`, confirming its account, access and settings first. */
  readPage: (source: HistorySource, cursor: string | null) => Promise<HistoryRead>
  /** Whether the repositories are still those confirmed, for the same accounts: checked before rows are shown. */
  stillCurrent: (sources: readonly HistorySource[]) => Promise<boolean>
}

/** A History request as the renderer sent it, checked; null when it isn't one. */
export function parseHistoryRequest(value: unknown): HistoryRequest | null {
  if (!isPlainObject(value)) return null
  const { kind } = value
  if (kind === 'open') {
    const scope = value['scope']
    if (!isPlainObject(scope)) return null
    if (scope['kind'] === 'workspace' || scope['kind'] === 'tracked')
      return { kind, scope: { kind: scope['kind'] } }
    const id = scope['id']
    return scope['kind'] === 'repository' && typeof id === 'string' && id.length <= 512
      ? { kind, scope: { kind: 'repository', id } }
      : null
  }
  const session = value['session']
  if (typeof session !== 'string' || session.length > 64) return null
  if (kind === 'older') {
    const query = value['query']
    // The query only decides when to stop; it never goes to GitHub, but a credential stays out anyway.
    return typeof query === 'string' &&
      query.length <= HISTORY_QUERY_MAX &&
      githubText(query) === query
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
}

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
  cancel: (owner: number, session: unknown) => void
  close: (owner: number) => void
} {
  const sessions = new Map<number, Session>()

  const step = async (
    owner: number,
    session: Session,
    options: { firstPages: boolean; enough: (rows: readonly HistoryRow[]) => boolean }
  ): Promise<HistoryAnswer> => {
    session.busy = true
    session.cancelled = false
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
        (stream) => {
          const source = byId.get(stream.repository)
          return source === undefined
            ? Promise.resolve('reset')
            : sources.readPage(source, stream.cursor)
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
      return {
        status: 'read',
        session: session.id,
        rows: result.rows,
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
          cancelled: false
        }
        sessions.set(owner, session)
        let inScope: HistorySource[] | null
        try {
          inScope = await sources.inScope(request.scope)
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
        return step(owner, session, { firstPages: true, enough: () => false })
      }
      const session = sessions.get(owner)
      if (session === undefined || session.id !== request.session || session.busy)
        return { status: 'stale' }
      if (request.kind === 'retry') {
        const stream = session.streams.find((each) => each.repository === request.repository)
        if (stream === undefined) return { status: 'stale' }
        retryHistoryStream(stream)
        return step(owner, session, { firstPages: false, enough: (rows) => rows.length > 0 })
      }
      const matches = historyMatcher(request.query)
      const names = new Map(
        session.sources.map((source) => [source.repository, [source.name, ...source.projects]])
      )
      return step(owner, session, {
        firstPages: false,
        enough: (rows) =>
          matches === null
            ? rows.length >= STEP_ROWS
            : rows.filter((row) => matches(row.task, names.get(row.repository) ?? [])).length >=
              STEP_MATCHES
      })
    },
    cancel: (owner, session) => {
      const current = sessions.get(owner)
      if (current !== undefined && current.id === session) current.cancelled = true
    },
    close: (owner) => {
      const current = sessions.get(owner)
      if (current !== undefined) current.cancelled = true
      sessions.delete(owner)
    }
  }
}
