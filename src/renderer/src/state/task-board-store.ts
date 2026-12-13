import { create } from 'zustand'
import type { TaskBoard, TaskRepository } from '../../../shared/task-board-api'

/** A repository on the board; one whose latest read failed keeps its earlier tasks, marked stale. */
export type BoardRepository = TaskRepository & { stale?: string }

/** Read again when the view opens after this long. */
const STALE_AFTER_MS = 5 * 60_000

type TaskBoardState = {
  /** The workspace the board belongs to: its file and folders. */
  workspace: string | null
  repositories: BoardRepository[]
  unconfigured: TaskBoard['unconfigured']
  readAt: number | null
  loading: boolean
  /** Why the last read failed as a whole. */
  error: string | null
  /** A repository id, or null for every project of the workspace. */
  scope: string | null
  query: string
  hideDone: boolean
  groupByProject: boolean
  /** Shows the workspace's board: read now when it has none, belongs to another workspace or is stale. */
  open: (workspace: string) => void
  refresh: () => void
  setScope: (scope: string | null) => void
  setQuery: (query: string) => void
  setHideDone: (hideDone: boolean) => void
  setGroupByProject: (groupByProject: boolean) => void
}

/**
 * A failed read keeps the earlier tasks of the same repository, unless the failure may mean another
 * account (signed out, no access, no gh): another identity's tasks are never shown.
 */
function withEarlier(next: TaskRepository, earlier: BoardRepository | undefined): BoardRepository {
  if (next.status === 'listed' || next.problem !== 'failed' || earlier?.status !== 'listed')
    return next
  return { ...earlier, stale: next.message }
}

let reading = 0

export const useTaskBoardStore = create<TaskBoardState>((set, get) => {
  const read = (workspace: string): void => {
    const generation = ++reading
    set({ loading: true })
    window.desktop
      .readTaskBoard()
      .then((board) => {
        if (generation !== reading || get().workspace !== workspace) return
        const earlier = new Map(get().repositories.map((each) => [each.id, each]))
        const repositories = board.repositories.map((each) =>
          withEarlier(each, earlier.get(each.id))
        )
        const scope = get().scope
        set({
          repositories,
          unconfigured: board.unconfigured,
          readAt: Date.parse(board.readAt),
          loading: false,
          error: null,
          scope: repositories.some((each) => each.id === scope) ? scope : null
        })
      })
      .catch((error: unknown) => {
        if (generation !== reading || get().workspace !== workspace) return
        set({ loading: false, error: error instanceof Error ? error.message : String(error) })
      })
  }
  return {
    workspace: null,
    repositories: [],
    unconfigured: [],
    readAt: null,
    loading: false,
    error: null,
    scope: null,
    query: '',
    hideDone: false,
    groupByProject: false,
    open: (workspace) => {
      const state = get()
      if (state.workspace !== workspace) {
        set({
          workspace,
          repositories: [],
          unconfigured: [],
          readAt: null,
          error: null,
          scope: null
        })
        read(workspace)
      } else if (
        !state.loading &&
        (state.readAt === null || Date.now() - state.readAt > STALE_AFTER_MS)
      )
        read(workspace)
    },
    refresh: () => {
      const { workspace } = get()
      if (workspace !== null) read(workspace)
    },
    setScope: (scope) => set({ scope }),
    setQuery: (query) => set({ query }),
    setHideDone: (hideDone) => set({ hideDone }),
    setGroupByProject: (groupByProject) => set({ groupByProject })
  }
})
