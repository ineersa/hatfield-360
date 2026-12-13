import { useMemo } from 'react'
import { create } from 'zustand'
import type { TaskScope } from '@/components/tasks/visible-tasks'
import type { TaskBoard } from '../../../shared/task-board-api'
import { type BoardRepository, syncedRepositories, taskScopeKey } from './task-board-sync'
import { useWorkspaceStore } from './workspace-store'
import { useWorktreeStore } from './worktree-store'

type TaskBoardState = {
  /** The scope the board belongs to (taskScopeKey); null before one is settled. */
  key: string | null
  repositories: BoardRepository[]
  unconfigured: TaskBoard['unconfigured']
  /** The tasks shown were confirmed for the signed-in account since the view opened. */
  verified: boolean
  loading: boolean
  /** Why the last read failed as a whole. */
  error: string | null
  scope: TaskScope
  query: string
  hideDone: boolean
  groupByProject: boolean
  /** The view opened on the scope: its tasks are read again, and not shown until they are. */
  open: (key: string) => void
  /** Forgets a board read for another scope, without reading. */
  follow: (key: string | null) => void
  /** The view closed: its tasks wait for the next open's confirmed read, and reads under way are dropped. */
  close: () => void
  refresh: () => void
  setScope: (scope: TaskScope) => void
  setQuery: (query: string) => void
  setHideDone: (hideDone: boolean) => void
  setGroupByProject: (groupByProject: boolean) => void
}

let reading = 0

export const useTaskBoardStore = create<TaskBoardState>((set, get) => {
  const read = (key: string): void => {
    const generation = ++reading
    set({ loading: true })
    window.desktop
      .readTaskBoard()
      .then((board) => {
        if (generation !== reading || get().key !== key) return
        const repositories = syncedRepositories(
          board.repositories,
          get().repositories,
          Date.parse(board.readAt)
        )
        const scope = get().scope
        set({
          repositories,
          unconfigured: board.unconfigured,
          verified: true,
          loading: false,
          error: null,
          scope:
            scope.kind !== 'repository' || repositories.some((each) => each.id === scope.id)
              ? scope
              : { kind: 'workspace' }
        })
      })
      .catch(() => {
        if (generation !== reading || get().key !== key) return
        // Main's message isn't shown: it could quote anything it read.
        set({ loading: false, error: 'The tasks couldn’t be read.' })
      })
  }
  const follow = (key: string | null): void => {
    if (get().key === key) return
    // Reads still under way belong to the old scope.
    reading++
    set({
      key,
      repositories: [],
      unconfigured: [],
      verified: false,
      loading: false,
      error: null,
      scope: { kind: 'workspace' }
    })
  }
  return {
    key: null,
    repositories: [],
    unconfigured: [],
    verified: false,
    loading: false,
    error: null,
    scope: { kind: 'workspace' },
    query: '',
    hideDone: false,
    groupByProject: false,
    open: (key) => {
      follow(key)
      set({ verified: false })
      read(key)
    },
    follow,
    close: () => {
      reading++
      set({ verified: false, loading: false })
    },
    refresh: () => {
      const { key } = get()
      if (key !== null) read(key)
    },
    setScope: (scope) => set({ scope }),
    setQuery: (query) => set({ query }),
    setHideDone: (hideDone) => set({ hideDone }),
    setGroupByProject: (groupByProject) => set({ groupByProject })
  }
})

/** The open workspace's settled task scope (taskScopeKey). */
export function useTaskScopeKey(): string | null {
  const workspace = useWorkspaceStore((state) => state.workspace)
  const projects = useWorktreeStore((state) => state.projects)
  return useMemo(() => taskScopeKey(workspace, projects), [workspace, projects])
}
