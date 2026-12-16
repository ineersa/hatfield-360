import { create } from 'zustand'
import type { BoardTask } from '@/components/tasks/visible-tasks'
import {
  HISTORY_WINDOW,
  type HistoryAnswer,
  historyOrder,
  type HistoryRow,
  type HistoryScope,
  type HistoryStream
} from '../../../shared/task-history-api'

/** The Tasks view's two destinations: the board of open work, or completed tasks newest first. */
export type TasksView = 'board' | 'history'

type Reading = 'open' | 'older' | 'retry'

type TaskHistoryState = {
  view: TasksView
  /** What History was opened for (historyIdentity); its rows belong to it alone. */
  identity: string | null
  session: string | null
  /** Shown rows, newest updated first, at most HISTORY_WINDOW. */
  rows: BoardTask[]
  streams: HistoryStream[]
  /** Newer rows were let go to stay within HISTORY_WINDOW: the list starts at this update time. */
  trimmed: string | null
  reading: Reading | null
  query: string
  /** Why the last read failed, in the app's words. */
  error: string | null
  setView: (view: TasksView) => void
  /** Starts History over for the scope, newest first. */
  open: (identity: string, scope: HistoryScope) => void
  /** Reads older completed tasks; with a query, until enough of them match. */
  older: () => void
  retry: (repository: string) => void
  cancel: () => void
  setQuery: (query: string) => void
  /** Forgets everything History read: the view closed, or what it was opened for changed. */
  forget: () => void
}

const keyOf = (row: HistoryRow): string => `${row.repository}#${row.task.number}`

/** The shown rows with new ones placed in order; past HISTORY_WINDOW the newest go. */
export function withHistoryRows(
  rows: readonly BoardTask[],
  added: readonly HistoryRow[]
): { rows: BoardTask[]; trimmed: boolean } {
  const known = new Set(rows.map((row) => row.key))
  const merged = [
    ...rows,
    ...added.flatMap((row) =>
      known.has(keyOf(row)) ? [] : [{ key: keyOf(row), repository: row.repository, task: row.task }]
    )
  ].toSorted(historyOrder)
  return merged.length > HISTORY_WINDOW
    ? { rows: merged.slice(merged.length - HISTORY_WINDOW), trimmed: true }
    : { rows: merged, trimmed: false }
}

let generation = 0

export const useTaskHistoryStore = create<TaskHistoryState>((set, get) => {
  const cleared = {
    identity: null,
    session: null,
    rows: [],
    streams: [],
    trimmed: null,
    reading: null,
    query: '',
    error: null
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
          return get().open(identity, scope)
        }
        const start = reading === 'open' ? [] : get().rows
        const { rows, trimmed } = withHistoryRows(start, answer.rows)
        const first = rows[0]
        set({
          session: answer.session,
          rows,
          streams: answer.streams,
          trimmed:
            trimmed && first !== undefined
              ? first.task.updatedAt
              : reading === 'open'
                ? null
                : get().trimmed,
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

  return {
    view: 'board',
    ...cleared,
    setView: (view) => set({ view }),
    open: (identity, next) => {
      scope = next
      // A search stays only while History is read again for the same accounts and scope.
      const query = get().identity === identity ? get().query : ''
      set({ ...cleared, identity, query })
      take(window.desktop.readTaskHistory({ kind: 'open', scope }), 'open', identity, scope)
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
    setQuery: (query) => set({ query }),
    forget: () => {
      generation++
      if (get().identity !== null) void window.desktop.closeTaskHistory().catch(() => undefined)
      set(cleared)
    }
  }
})
