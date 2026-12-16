import { useMemo } from 'react'
import { create } from 'zustand'
import type { TaskScope } from '@/components/tasks/visible-tasks'
import type { Task, TaskBoard, TaskBoardRequest } from '../../../shared/task-board-api'
import {
  type BoardRepository,
  type DetailsState,
  contextKept,
  detailsIdentity,
  followingRead,
  keptDetails,
  syncedRepositories,
  taskScopeKey
} from './task-board-sync'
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
  /** Tasks' details by detailsIdentity: only those of tasks the board still lists as read. */
  details: Record<string, DetailsState>
  scope: TaskScope
  query: string
  /** Done is left out, and not read, until shown. */
  hideDone: boolean
  groupByProject: boolean
  /** The view opened on the scope: its tasks are confirmed again, and not shown until they are. */
  open: (key: string) => void
  /** Forgets a board read for another scope, without reading. */
  follow: (key: string | null) => void
  /** The view closed: its tasks wait for the next open's confirmed read, and reads under way are dropped. */
  close: () => void
  /** Reads every list from GitHub again. */
  refresh: () => void
  /** Reads the task's issue body, unless held or being read for the same identity. */
  /** Reads a task's details not held yet, or, with `retry`, read again after a failure. */
  readDetails: (repository: BoardRepository, task: Task, retry?: boolean) => void
  setScope: (scope: TaskScope) => void
  setQuery: (query: string) => void
  setHideDone: (hideDone: boolean) => void
  setGroupByProject: (groupByProject: boolean) => void
}

let reading = 0
let asking = 0

export const useTaskBoardStore = create<TaskBoardState>((set, get) => {
  const read = (key: string, reread: TaskBoardRequest['reread']): void => {
    const generation = ++reading
    const request: TaskBoardRequest = { done: !get().hideDone, reread }
    set({ loading: true })
    window.desktop
      .readTaskBoard(request)
      .then((board) => {
        if (generation !== reading || get().key !== key) return
        const repositories = syncedRepositories(board.repositories, get().repositories)
        const scope = get().scope
        // A search typed for one account's or settings' tasks isn't carried to another's.
        const kept = contextKept(get().repositories, repositories)
        set({
          ...(kept ? {} : { query: '' }),
          repositories,
          unconfigured: board.unconfigured,
          verified: true,
          loading: false,
          error: null,
          details: keptDetails(get().details, repositories),
          scope:
            scope.kind !== 'repository' || repositories.some((each) => each.id === scope.id)
              ? scope
              : { kind: 'workspace' }
        })
        // As Done is now: hidden meanwhile, it isn't read; shown meanwhile, it is.
        const next = followingRead(request, board.repositories, !get().hideDone)
        if (next !== null) read(key, next.reread)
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
      details: {},
      scope: { kind: 'workspace' },
      query: ''
    })
  }
  return {
    key: null,
    repositories: [],
    unconfigured: [],
    verified: false,
    loading: false,
    error: null,
    details: {},
    scope: { kind: 'workspace' },
    query: '',
    hideDone: true,
    groupByProject: true,
    open: (key) => {
      follow(key)
      set({ verified: false })
      read(key, 'none')
    },
    follow,
    close: () => {
      reading++
      // Details and the search wait for the next confirmation as the tasks do; the view's choices stay.
      set({ verified: false, loading: false, details: {}, query: '' })
    },
    refresh: () => {
      const { key } = get()
      if (key !== null) read(key, 'all')
    },
    readDetails: (repository, task, retry = false) => {
      const identity = detailsIdentity(repository, task)
      const { key, verified } = get()
      if (identity === null || key === null || !verified || repository.status !== 'listed') return
      const held = get().details[identity]
      if (held !== undefined && !(retry && held.status === 'failed')) return
      const request = ++asking
      set({ details: { ...get().details, [identity]: { status: 'reading', request } } })
      const settle = (result: DetailsState): void => {
        // Kept only for this request, while the board still lists the task as it was asked for.
        const now = get().details[identity]
        if (get().key !== key || now?.status !== 'reading' || now.request !== request) return
        set({ details: { ...get().details, [identity]: result } })
      }
      window.desktop
        .readTaskDetails({
          repository: repository.id,
          number: task.number,
          confirmation: repository.confirmation,
          viewer: repository.viewer,
          field: repository.field,
          stage: task.stage,
          updatedAt: task.updatedAt
        })
        .then(settle)
        .catch(() => settle({ status: 'failed', message: 'The issue couldn’t be read.' }))
    },
    setScope: (scope) => set({ scope }),
    setQuery: (query) => set({ query }),
    setHideDone: (hideDone) => {
      set({ hideDone })
      const { key, verified, loading, repositories } = get()
      // Done is read when first shown; a read under way isn't replaced: Done follows it.
      if (
        !hideDone &&
        key !== null &&
        verified &&
        !loading &&
        repositories.some((each) => each.status === 'listed' && !each.stages.DONE.read)
      )
        read(key, 'none')
    },
    setGroupByProject: (groupByProject) => set({ groupByProject })
  }
})

/** The open workspace's settled task scope (taskScopeKey). */
export function useTaskScopeKey(): string | null {
  const workspace = useWorkspaceStore((state) => state.workspace)
  const projects = useWorktreeStore((state) => state.projects)
  return useMemo(() => taskScopeKey(workspace, projects), [workspace, projects])
}
