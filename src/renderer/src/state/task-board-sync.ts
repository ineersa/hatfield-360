import { taskKey } from '../components/tasks/visible-tasks'
import { projectRepositories } from '../../../shared/project-repositories'
import {
  type AnsweringAccount,
  type Task,
  type TaskBoardRequest,
  type TaskDetailsRequest,
  type TaskDetailsResult,
  type TaskRepository,
  WORKFLOW_STAGES
} from '../../../shared/task-board-api'
import type { WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'

/** A repository on the board, with when its tasks were read; `stale` says why a later read failed. */
export type BoardRepository = TaskRepository & { readAt: number | null; stale?: string }

/**
 * The repositories after a read, each listed one with the time its lists were read from GitHub. A
 * repository whose read failed keeps its earlier tasks only when the failure was passing (timeout,
 * rate limit, network) and the read had reached the very confirmation they were read under (folder,
 * settings, pin, account and field): tasks of another or an unconfirmed one are never shown.
 */
export function syncedRepositories(
  next: readonly TaskRepository[],
  earlier: readonly BoardRepository[]
): BoardRepository[] {
  return next.map((repository) => {
    if (repository.status === 'listed')
      return { ...repository, readAt: Date.parse(repository.listedAt) }
    const before = earlier.find((each) => each.id === repository.id)
    if (
      repository.problem === 'unavailable' &&
      repository.confirmation !== null &&
      before?.status === 'listed' &&
      before.confirmation === repository.confirmation &&
      before.viewer === repository.viewer
    )
      // Whose added project it is was checked with this read.
      return { ...before, added: repository.added, stale: repository.message }
    return { ...repository, readAt: null }
  })
}

/**
 * Which repositories the board reads: the workspace's projects and the repositories git found in
 * them, settled; null while git hasn't looked at a project yet. Branches and commits don't count.
 */
export function taskScopeKey(
  workspace: WorkspaceView | null,
  projects: Readonly<Record<string, ProjectWorktrees>>
): string | null {
  if (workspace === null) return null
  const folders: string[] = []
  for (const folder of workspace.folders) {
    if (folder.kind !== 'project' || folder.missing) continue
    const project = projects[folder.path]
    if (project === undefined) return null
    folders.push(folder.path, ...projectRepositories(project).map((each) => `\t${each.folder}`))
  }
  return [workspace.file ?? '', ...folders].join('\n')
}

/**
 * The read to make after one answered, with Done as it is shown now (`done`): reused lists past
 * their freshness are read again in the background, once, after a plain open; and Done, shown
 * meanwhile but not asked for, is read then.
 */
export function followingRead(
  asked: TaskBoardRequest,
  repositories: readonly TaskRepository[],
  done: boolean
): TaskBoardRequest | null {
  const listed = repositories.flatMap((repository) =>
    repository.status === 'listed' ? [repository] : []
  )
  if (asked.reread === 'none' && listed.some((repository) => repository.expired))
    return { done, reread: 'expired' }
  if (done && !asked.done && listed.some((repository) => !repository.stages.DONE.read))
    return { done, reread: 'none' }
  return null
}

/** The repositories with the summaries their tasks' details gave, for the tasks they were read for. */
export function withReadExcerpts(
  repositories: readonly BoardRepository[],
  details: Readonly<Record<string, DetailsState>>
): BoardRepository[] {
  return repositories.map((repository) => {
    if (repository.status !== 'listed') return repository
    const stages = { ...repository.stages }
    for (const stage of WORKFLOW_STAGES)
      stages[stage] = {
        ...stages[stage],
        tasks: stages[stage].tasks.map((task) => {
          const identity = detailsIdentity(repository, task)
          const read = identity === null ? undefined : details[identity]
          return read?.status === 'read' ? { ...task, excerpt: read.excerpt } : task
        })
      }
    return { ...repository, stages }
  })
}

/** The task listing identity main validates for reading details or starting an agent. */
export const taskDetailsRequest = (
  repository: BoardRepository,
  task: Task
): TaskDetailsRequest | null =>
  repository.status === 'listed'
    ? {
        repository: repository.id,
        number: task.number,
        confirmation: repository.confirmation,
        viewer: repository.viewer,
        field: repository.field,
        stage: task.stage,
        updatedAt: task.updatedAt
      }
    : null

/**
 * What a task's details were read for: the confirmation, account and field its repository was
 * listed with, and the task's own identity, stage and version. Any change makes them another read.
 */
export const detailsIdentity = (repository: BoardRepository, task: Task): string | null =>
  repository.status === 'listed'
    ? JSON.stringify([
        repository.confirmation,
        repository.viewer,
        repository.field,
        taskKey(repository.id, task.number),
        task.stage,
        task.updatedAt
      ])
    : null

/** Details as the board holds them: being read (by the request numbered `request`), or the answer. */
export type DetailsState = { status: 'reading'; request: number } | TaskDetailsResult

/**
 * The details worth keeping after the board was read: only those of tasks it still lists for the
 * same confirmation and version, so what is held never outgrows the board. A failure stays, to be
 * tried again only when asked; one that asked for the board to be read again goes.
 */
export function keptDetails(
  details: Readonly<Record<string, DetailsState>>,
  repositories: readonly BoardRepository[]
): Record<string, DetailsState> {
  const listed = new Set(
    repositories.flatMap((repository) =>
      repository.status === 'listed'
        ? Object.values(repository.stages).flatMap((stage) =>
            stage.tasks.map((task) => detailsIdentity(repository, task))
          )
        : []
    )
  )
  return Object.fromEntries(
    Object.entries(details).filter(
      ([identity, state]) => listed.has(identity) && state.status !== 'unavailable'
    )
  )
}

/** Each listed repository's id and the confirmation its tasks were read under. */
const confirmedOf = (repositories: readonly BoardRepository[]): Map<string, string> =>
  new Map(
    repositories.flatMap((repository) =>
      repository.status === 'listed' ? [[repository.id, repository.confirmation]] : []
    )
  )

/**
 * Whether a read kept every repository the board listed under the same confirmation (account,
 * field, settings, pin): what was typed or chosen while they showed belongs to that context only.
 * Repositories newly listed don't change it.
 */
export function contextKept(
  before: readonly BoardRepository[],
  after: readonly BoardRepository[]
): boolean {
  const now = confirmedOf(after)
  return [...confirmedOf(before)].every(([id, confirmation]) => now.get(id) === confirmation)
}

/**
 * What GitHub confirmed for Add project's suggestions, check and preview: each repository's
 * confirmation, and the account answering on each host. Held through passing failures, so another
 * account after one is still told apart from the one before.
 */
export type ConfirmedContext = {
  repositories: ReadonlyMap<string, string>
  accounts: ReadonlyMap<string, string>
}

export const NO_CONTEXT: ConfirmedContext = { repositories: new Map(), accounts: new Map() }

/** The host a repository's `id` names: `owner/repo` leaves out github.com. */
const hostOf = (id: string): string => {
  const [host, ...rest] = id.split('/')
  return rest.length === 2 && host !== undefined ? host : 'github.com'
}

/**
 * The context with what a board read confirmed; null when the read shows it to be another: a
 * repository under another confirmation, not named any more or refused for a lasting reason, or
 * another account answering on a host. An added project names that account, as gh confirms it with
 * every board read. A workspace project's folder may have a `gh` of its own: the account it is read
 * as never says whose the host is, and counts as another only when newly read with no added project
 * to tell. A passing failure changes nothing of it.
 */
export function contextRead(
  context: ConfirmedContext,
  repositories: readonly BoardRepository[]
): ConfirmedContext | null {
  const now = new Map(repositories.map((repository) => [repository.id, repository]))
  for (const [id, confirmation] of context.repositories) {
    const repository = now.get(id)
    if (repository === undefined) return null
    if (repository.status === 'problem' && repository.problem !== 'unavailable') return null
    // A passing failure before any confirmation names none.
    if (repository.confirmation !== null && repository.confirmation !== confirmation) return null
  }
  const told = new Map<string, string>()
  for (const { id, added } of repositories) {
    if (added === null) continue
    const host = hostOf(id)
    const before = told.get(host) ?? context.accounts.get(host)
    if (before !== undefined && before !== added.account) return null
    told.set(host, added.account)
  }
  const confirmed = new Map(context.repositories)
  for (const repository of repositories) {
    if (confirmed.has(repository.id)) continue
    const host = hostOf(repository.id)
    const account = told.has(host) ? undefined : context.accounts.get(host)
    const refused =
      repository.status === 'problem' &&
      (repository.problem === 'signed-out' || repository.problem === 'account-changed')
    if (account !== undefined && (refused || (repository.viewer ?? account) !== account))
      return null
    if (repository.confirmation !== null) confirmed.set(repository.id, repository.confirmation)
  }
  return { repositories: confirmed, accounts: new Map([...context.accounts, ...told]) }
}

/** The context with the accounts that answered Add project; null when one isn't its host's so far. */
export function contextAnswered(
  context: ConfirmedContext,
  answers: readonly AnsweringAccount[]
): ConfirmedContext | null {
  const accounts = new Map(context.accounts)
  for (const { host, login } of answers) {
    const before = accounts.get(host)
    if (before !== undefined && before !== login) return null
    if (login !== null) accounts.set(host, login)
  }
  return { ...context, accounts }
}

/** The context without a repository the user removed: its absence from the next read is expected. */
export const contextWithout = (context: ConfirmedContext, id: string): ConfirmedContext => ({
  ...context,
  repositories: new Map([...context.repositories].filter(([each]) => each !== id))
})

/** A task opened on the board, bound to the confirmation its repository was listed under. */
export type BoardSelection = { key: string; repository: string; confirmation: string }

/** The selection of task `key` in `repository`, while that repository is listed; else none. */
export const selectionOf = (
  repository: BoardRepository | undefined,
  key: string
): BoardSelection | null =>
  repository?.status === 'listed'
    ? { key, repository: repository.id, confirmation: repository.confirmation }
    : null

/** Whether the selection's repository is still listed under the confirmation it was opened under. */
export const selectionHolds = (
  selection: BoardSelection,
  repositories: readonly BoardRepository[]
): boolean => confirmedOf(repositories).get(selection.repository) === selection.confirmation
