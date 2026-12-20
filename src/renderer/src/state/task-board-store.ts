import { useMemo } from 'react'
import { create } from 'zustand'
import type { TaskScope } from '@/components/tasks/visible-tasks'
import type {
  AnsweringAccount,
  Task,
  TaskBoard,
  TaskBoardRequest,
  TaskProjectAddRequest,
  TaskProjectChange,
  TaskProjectCheck,
  TaskRepositorySuggestions
} from '../../../shared/task-board-api'
import {
  type BoardRepository,
  type DetailsState,
  NO_CONTEXT,
  contextAnswered,
  contextKept,
  contextRead,
  contextWithout,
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
  /** Why the projects added to Tasks couldn't be read, as the last read said. */
  projectsProblem: string | null
  /** The removal made last in this opening of the view, while its Undo is offered. */
  removed: RemovedProject | null
  /** Why the latest remove or Undo didn't happen. */
  projectError: string | null
  /** The confirmed context the view shows: a new one for every open, close, scope and account change. */
  opening: number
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
  /** Lists the repositories Add project suggests; the store keeps none of them. */
  suggestRepositories: () => Promise<TaskRepositorySuggestions>
  /** Asks main what adding the typed repository would show; nothing changes. */
  checkProject: (repository: string) => Promise<TaskProjectCheck>
  /** Adds a checked repository, then shows every project with it. */
  addProject: (request: TaskProjectAddRequest) => Promise<TaskProjectChange>
  /** Removes an added project from Tasks, offering Undo; the board drops it at once. */
  removeProject: (repository: BoardRepository) => void
  /** Puts back the project removed last. */
  undoRemove: () => void
  dismissRemoved: () => void
}

/**
 * A removal just made: the Undo main handed out for it, and whether a workspace project still
 * lists its repository. Nothing names the project: the notice may outlast what was confirmed.
 */
type RemovedProject = { undo: string; workspace: boolean }

const PROJECT_FAILED = 'Tasks couldn’t change its projects.'

const ACCOUNT_MOVED = 'gh answers as another account now, or as none: open Add project again.'

let reading = 0
/** The view's opening a project change belongs to: one answered after the view closed or moved on changes nothing. */
let session = 0
let asking = 0
/** What Add project may go on showing: begun anew with each opening of the view. */
let context = NO_CONTEXT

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
        const confirmed = contextRead(context, repositories)
        context = confirmed ?? contextRead(NO_CONTEXT, repositories) ?? NO_CONTEXT
        // A search typed, or a removal made, for one account's or settings' tasks isn't carried to another's.
        const kept = contextKept(get().repositories, repositories)
        set({
          ...(kept ? {} : { query: '', removed: null }),
          // Add project's suggestions and check go with the account they were read for.
          ...(confirmed === null ? { opening: get().opening + 1 } : {}),
          repositories,
          unconfigured: board.unconfigured,
          projectsProblem: board.projectsProblem,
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
    // Reads and project changes still under way belong to the old scope.
    reading++
    session++
    context = NO_CONTEXT
    set({
      opening: get().opening + 1,
      key,
      repositories: [],
      unconfigured: [],
      projectsProblem: null,
      removed: null,
      projectError: null,
      verified: false,
      loading: false,
      error: null,
      details: {},
      scope: { kind: 'workspace' },
      query: ''
    })
  }
  /** The board read again for its scope as it is now, after a project changed. */
  const reread = (): void => {
    const { key } = get()
    if (key !== null) read(key, 'none')
  }
  /**
   * Holds the accounts that answered Add project, opened as `opening`, to those before: another
   * closes it, with the names listed, typed and checked, and puts the board, which may be the
   * account's before, behind a new confirmation.
   */
  const answered = (opening: number, accounts: readonly AnsweringAccount[]): void => {
    if (get().opening !== opening) return
    const confirmed = contextAnswered(context, accounts)
    context = confirmed ?? NO_CONTEXT
    if (confirmed !== null) return
    set({
      opening: opening + 1,
      verified: false,
      repositories: [],
      details: {},
      query: '',
      removed: null,
      projectError: ACCOUNT_MOVED
    })
    reread()
  }
  return {
    key: null,
    repositories: [],
    unconfigured: [],
    projectsProblem: null,
    removed: null,
    projectError: null,
    opening: 0,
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
      session++
      context = NO_CONTEXT
      set({
        verified: false,
        removed: null,
        projectError: null,
        opening: get().opening + 1
      })
      read(key, 'none')
    },
    follow,
    close: () => {
      reading++
      session++
      context = NO_CONTEXT
      // Details, the search and an Undo wait for, or go before, the next confirmation as the tasks do;
      // the view's choices stay.
      set({
        opening: get().opening + 1,
        verified: false,
        loading: false,
        details: {},
        query: '',
        removed: null,
        projectError: null
      })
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
    setGroupByProject: (groupByProject) => set({ groupByProject }),
    suggestRepositories: async () => {
      const { opening } = get()
      const result = await window.desktop.suggestTaskRepositories().catch(
        () =>
          ({
            status: 'problem',
            message: 'Tasks couldn’t list your repositories.'
          }) as const
      )
      if (result.status === 'listed')
        // One that listed nothing for a problem confirmed no account.
        answered(
          opening,
          result.accounts.filter((each) => each.problem === null || each.repositories.length > 0)
        )
      return result
    },
    checkProject: async (repository) => {
      const { opening } = get()
      const result = await window.desktop
        .checkTaskProject({ repository })
        .catch((): TaskProjectCheck => ({ status: 'problem', message: PROJECT_FAILED }))
      if (result.status === 'ready')
        answered(opening, [{ host: result.preview.host, login: result.preview.account }])
      else if (result.account !== undefined) answered(opening, [result.account])
      return result
    },
    addProject: async (request) => {
      const opened = session
      const { opening } = get()
      const result = await window.desktop
        .addTaskProject(request)
        .catch((): TaskProjectChange => ({ status: 'problem', message: PROJECT_FAILED }))
      if (result.status === 'problem' && result.account !== undefined)
        answered(opening, [result.account])
      // Shown under All projects, where an added project always is.
      if (result.status === 'done' && opened === session) {
        set({ scope: { kind: 'all' }, removed: null, projectError: null })
        reread()
      }
      return result
    },
    removeProject: (repository) => {
      const opened = session
      if (repository.added === null || !get().verified) return
      const { id } = repository
      // Gone from the board at once, unless a workspace project still names it; read again after.
      const workspace = repository.projects.length > 0
      const rest = get().repositories.filter((each) => each.id !== id)
      const { scope } = get()
      // A read begun before the removal would bring it back: its answer is dropped.
      reading++
      context = contextWithout(context, id)
      set({
        loading: false,
        repositories: workspace
          ? get().repositories.map((each) => (each.id === id ? { ...each, added: null } : each))
          : rest,
        details: workspace ? get().details : keptDetails(get().details, rest),
        // A search or the project's own scope may have been for its tasks: neither stays.
        ...(workspace ? {} : { query: '' }),
        scope:
          !workspace && scope.kind === 'repository' && scope.id === id ? { kind: 'all' } : scope,
        projectError: null,
        removed: null
      })
      void window.desktop
        .removeTaskProject({ id, account: repository.added.account })
        .catch(() => ({ status: 'problem', message: PROJECT_FAILED }) as const)
        .then((result) => {
          if (opened !== session) return
          set(
            result.status === 'removed'
              ? { removed: { undo: result.undo, workspace }, projectError: null }
              : { removed: null, projectError: result.message }
          )
          reread()
        })
    },
    undoRemove: () => {
      const opened = session
      const { removed } = get()
      if (removed === null) return
      set({ removed: null })
      void window.desktop
        .restoreTaskProject({ undo: removed.undo })
        .catch(() => ({ status: 'problem', message: PROJECT_FAILED }) as const)
        .then((result) => {
          if (opened !== session) return
          set({ projectError: result.status === 'done' ? null : result.message })
          reread()
        })
    },
    dismissRemoved: () => set({ removed: null, projectError: null })
  }
})

/** The open workspace's settled task scope (taskScopeKey). */
export function useTaskScopeKey(): string | null {
  const workspace = useWorkspaceStore((state) => state.workspace)
  const projects = useWorktreeStore((state) => state.projects)
  return useMemo(() => taskScopeKey(workspace, projects), [workspace, projects])
}
