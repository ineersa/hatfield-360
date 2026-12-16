import type { Task, TaskDetailsResult, TaskSourceProblem } from './task-board-api'

/** Issues read per page of one repository's completed tasks. */
export const HISTORY_PAGE = 50

/** Rows History keeps shown at once; continuing past it lets go of the newest. */
export const HISTORY_WINDOW = 2000

/** The longest History query accepted. */
export const HISTORY_QUERY_MAX = 256

/** Which repositories History reads, as the board's scope names them. */
export type HistoryScope =
  | { kind: 'workspace' }
  | { kind: 'tracked' }
  | { kind: 'repository'; id: string }

/** A completed task and the repository (its id) it belongs to. */
export type HistoryRow = { repository: string; task: Task }

/** One repository's completed tasks as History has read them. */
export type HistoryStream = {
  repository: string
  name: string
  projects: string[]
  /** The account they were read as. */
  viewer: string
  /** The workflow field's configured name. */
  field: string
  /** Rows of this repository shown so far. */
  shown: number
  /** DONE issues GitHub holds. */
  total: number
  /** `more`: older ones remain unread; `complete`: every one was read; `failed`: reading stopped. */
  state: 'more' | 'complete' | 'failed'
  /** The oldest update time read: nothing older of this repository has been read. */
  readThrough: string | null
  /** Read but left out: no longer DONE, or not in a form to show. */
  dropped: number
  /** Read but changed while History read them: Refresh shows them in place. */
  changed: number
  /** Why reading stopped, in the app's words. */
  problem: { problem: TaskSourceProblem; message: string } | null
}

export type HistoryRequest =
  /**
   * Starts History over: the newest page of each repository in scope, of those the board shows
   * listed, each under the confirmation (its opaque token) it shows.
   */
  | { kind: 'open'; scope: HistoryScope; repositories: HistoryListing[] }
  /** Reads older pages, bounded; with a query, until enough rows match it. */
  | { kind: 'older'; session: string; query: string }
  /** Reads a failed repository again, after confirming it again. */
  | { kind: 'retry'; session: string; repository: string }

/** A repository as the board shows it listed: History reads it only under that confirmation. */
export type HistoryListing = { id: string; confirmation: string }

/** The most repositories one History session reads. */
export const HISTORY_REPOSITORIES_MAX = 256

/** A row History showed, as shown: its body is read only while the session still shows it. */
export type HistoryDetailsRequest = {
  session: string
  repository: string
  number: number
  updatedAt: string
}

export type HistoryAnswer =
  | {
      status: 'read'
      session: string
      /** The rows newly shown, newest updated first. */
      rows: HistoryRow[]
      /** Rows let go, the newest, to keep at most HISTORY_WINDOW shown: no longer readable. */
      evicted: { repository: string; number: number }[]
      /** Rows read that can show but wait for Show older: the step's or the window's room ran out. */
      pending: number
      /** Rows read that are newer than a full window's newest: Back to newest shows them. */
      above: number
      /** Newer rows were let go: the list starts at this update time. */
      trimmed: string | null
      streams: HistoryStream[]
      /** Cancelled before it read all it would have. */
      cancelled: boolean
    }
  /** The account, access, settings or scope changed: everything History showed goes. */
  | { status: 'reset'; message: string }
  /** For a session that is no longer the current one, or is busy: ignored. */
  | { status: 'stale' }

export const TASK_HISTORY_CHANNELS = {
  read: 'task-history:read',
  cancel: 'task-history:cancel',
  close: 'task-history:close',
  details: 'task-history:details'
} as const

export type TaskHistoryApi = {
  /** Reads completed workflow tasks of the repositories the board confirmed, read-only. */
  readTaskHistory: (request: HistoryRequest) => Promise<HistoryAnswer>
  /** Stops the session's read after the pages under way. */
  cancelTaskHistory: (session: string) => Promise<void>
  /** Forgets the window's History session. */
  closeTaskHistory: () => Promise<void>
  /** Reads the issue body of a row the window's current History session shows. */
  readHistoryDetails: (request: HistoryDetailsRequest) => Promise<TaskDetailsResult>
}

/** Newest updated first; then by repository and number, so equal times always sort alike. */
export function historyOrder(a: HistoryRow, b: HistoryRow): number {
  const time = Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt)
  if (time !== 0) return time
  if (a.repository !== b.repository) return a.repository < b.repository ? -1 : 1
  return b.task.number - a.task.number
}

/**
 * Whether a row matches a History query: `#123` is that number exactly; bare digits match a number
 * starting with them or the title; other text matches the title or a project's name. Null for an
 * empty query.
 */
export function historyMatcher(
  query: string
): ((task: Pick<Task, 'number' | 'title'>, names: readonly string[]) => boolean) | null {
  const words = query.trim().toLowerCase()
  if (words === '') return null
  const exact = /^#(\d+)$/.exec(words)?.[1]
  if (exact !== undefined) return (task) => String(task.number) === String(Number(exact))
  const digits = /^\d+$/.test(words)
  return (task, names) =>
    (digits && String(task.number).startsWith(words)) ||
    task.title.toLowerCase().includes(words) ||
    names.some((name) => name.toLowerCase().includes(words))
}
