import { create } from 'zustand'
import type { BoardTask } from '@/components/tasks/visible-tasks'
import type { Task } from '../../../shared/task-board-api'
import {
  HISTORY_QUERY_MAX,
  type HistoryAnswer,
  type HistoryListing,
  historyOrder,
  type HistoryRow,
  type HistoryScope,
  type HistoryStream
} from '../../../shared/task-history-api'
import type { DetailsState } from './task-board-sync'

/** The Tasks view's two destinations: the board of open work, or completed tasks newest first. */
export type TasksView = 'board' | 'history'

type Reading = 'open' | 'older' | 'retry'

type TaskHistoryState = {
  view: TasksView
  /** What History was opened for (historyIdentity); its rows belong to it alone. */
  identity: string | null
  session: string | null
  /** Shown rows, newest updated first, as main keeps them: at most HISTORY_WINDOW. */
  rows: BoardTask[]
  streams: HistoryStream[]
  /** Newer rows were let go to stay within HISTORY_WINDOW: the list starts at this update time. */
  trimmed: string | null
  /** Rows read that wait for Show older: the step's or the window's room ran out. */
  pending: number
  /** Rows read newer than the full window's newest: Back to newest shows them. */
  above: number
  reading: Reading | null
  query: string
  /** Why the last read failed, in the app's words. */
  error: string | null
  /** Shown rows' details by historyDetailsKey: they go with the session and the rows shown. */
  details: Record<string, DetailsState>
  setView: (view: TasksView) => void
  /** Starts History over for the scope, newest first. */
  open: (identity: string, scope: HistoryScope, listings: readonly HistoryListing[]) => void
  /** Reads older completed tasks; with a query, until enough of them match. */
  older: () => void
  retry: (repository: string) => void
  cancel: () => void
  setQuery: (query: string) => void
  /** Reads a shown row's issue body not held yet, or, with `retry`, again after a failure. */
  readDetails: (repository: string, task: Task, retry?: boolean) => void
  /** Forgets everything History read: the view closed, or what it was opened for changed. */
  forget: () => void
}

const keyOf = (row: HistoryRow): string => `${row.repository}#${row.task.number}`

/**
 * The shown rows as main keeps them: those it let go removed, new ones placed in order, none
 * twice. Main bounds them to HISTORY_WINDOW; the renderer lets go of nothing on its own.
 */
export function withHistoryRows(
  rows: readonly BoardTask[],
  added: readonly HistoryRow[],
  evicted: readonly { repository: string; number: number }[] = []
): BoardTask[] {
  const gone = new Set(evicted.map((row) => `${row.repository}#${row.number}`))
  const kept = rows.filter((row) => !gone.has(row.key))
  const known = new Set(kept.map((row) => row.key))
  return [
    ...kept,
    ...added.flatMap((row) =>
      known.has(keyOf(row)) ? [] : [{ key: keyOf(row), repository: row.repository, task: row.task }]
    )
  ].toSorted(historyOrder)
}

/** What a row's details were read for: the session that showed it and the row's version. */
export const historyDetailsKey = (session: string, repository: string, task: Task): string =>
  JSON.stringify([session, repository, task.number, task.updatedAt])

let generation = 0
let asking = 0

export const useTaskHistoryStore = create<TaskHistoryState>((set, get) => {
  const cleared = {
    identity: null,
    session: null,
    rows: [],
    streams: [],
    trimmed: null,
    pending: 0,
    above: 0,
    reading: null,
    query: '',
    error: null,
    details: {}
  } satisfies Partial<TaskHistoryState>

  const take = (
    request: Promise<HistoryAnswer>,
    reading: Reading,
    identity: string,
    scope: HistoryScope
  ): void => {
    const mine = ++generation
    set({ reading, error: null })
    request
      .then((answer) => {
        if (mine !== generation || get().identity !== identity) return
        if (answer.status === 'stale') return set({ reading: null })
        if (answer.status === 'reset') {
          // Nothing read before the change stays. Reading again from the newest is tried once:
          // a scope History can't read at all says so rather than asking again.
          if (reading === 'open') return set({ ...cleared, identity, error: answer.message })
          set({ ...cleared, identity })
          return get().open(identity, scope, listings)
        }
        const start = reading === 'open' ? [] : get().rows
        const rows = withHistoryRows(start, answer.rows, answer.evicted)
        // Details are kept only for rows still shown in the same session.
        const shown = new Set(
          rows.map((row) => historyDetailsKey(answer.session, row.repository, row.task))
        )
        set({
          session: answer.session,
          rows,
          details: Object.fromEntries(
            Object.entries(get().details).filter(([key]) => shown.has(key))
          ),
          streams: answer.streams,
          pending: answer.pending,
          above: answer.above,
          trimmed: answer.trimmed,
          reading: null
        })
      })
      .catch(() => {
        if (mine !== generation || get().identity !== identity) return
        // Main's message isn't shown: it could quote anything it read.
        // What was read goes with the session it belonged to.
        set({ ...cleared, identity, error: 'Completed tasks couldn’t be read.' })
      })
  }

  let scope: HistoryScope = { kind: 'workspace' }
  let listings: readonly HistoryListing[] = []

  return {
    view: 'board',
    ...cleared,
    setView: (view) => set({ view }),
    open: (identity, next, shown) => {
      scope = next
      listings = shown
      // A search stays only while History is read again for the same accounts and scope.
      const query = get().identity === identity ? get().query : ''
      set({ ...cleared, identity, query })
      take(
        window.desktop.readTaskHistory({ kind: 'open', scope, repositories: [...listings] }),
        'open',
        identity,
        scope
      )
    },
    older: () => {
      const { session, identity, reading, query } = get()
      if (session === null || identity === null || reading !== null) return
      take(
        window.desktop.readTaskHistory({ kind: 'older', session, query: query.trim() }),
        'older',
        identity,
        scope
      )
    },
    retry: (repository) => {
      const { session, identity, reading } = get()
      if (session === null || identity === null || reading !== null) return
      take(
        window.desktop.readTaskHistory({ kind: 'retry', session, repository }),
        'retry',
        identity,
        scope
      )
    },
    cancel: () => {
      const { session } = get()
      if (session !== null) void window.desktop.cancelTaskHistory(session).catch(() => undefined)
    },
    // Main accepts no longer query: Search older never sends one it would refuse.
    setQuery: (query) => set({ query: query.slice(0, HISTORY_QUERY_MAX) }),
    readDetails: (repository, task, retry = false) => {
      const { session, rows } = get()
      const shown = rows.some(
        (row) =>
          row.repository === repository &&
          row.task.number === task.number &&
          row.task.updatedAt === task.updatedAt
      )
      if (session === null || !shown) return
      const key = historyDetailsKey(session, repository, task)
      const held = get().details[key]
      if (held !== undefined && !(retry && held.status === 'failed')) return
      const request = ++asking
      set({ details: { ...get().details, [key]: { status: 'reading', request } } })
      const settle = (result: DetailsState): void => {
        // Kept only for this request, while the session still shows the row.
        const now = get().details[key]
        if (get().session !== session || now?.status !== 'reading' || now.request !== request)
          return
        set({ details: { ...get().details, [key]: result } })
      }
      window.desktop
        .readHistoryDetails({
          session,
          repository,
          number: task.number,
          updatedAt: task.updatedAt
        })
        .then(settle)
        .catch(() => settle({ status: 'failed', message: 'The issue couldn’t be read.' }))
    },
    forget: () => {
      generation++
      if (get().identity !== null) void window.desktop.closeTaskHistory().catch(() => undefined)
      set(cleared)
    }
  }
})
