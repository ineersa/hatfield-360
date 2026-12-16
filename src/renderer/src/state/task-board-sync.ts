import { taskKey } from '../components/tasks/visible-tasks'
import { projectRepositories } from '../../../shared/project-repositories'
import type {
  Task,
  TaskBoardRequest,
  TaskDetailsResult,
  TaskRepository
} from '../../../shared/task-board-api'
import type { WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'

/** A repository on the board, with when its tasks were read; `stale` says why a later read failed. */
export type BoardRepository = TaskRepository & { readAt: number | null; stale?: string }

/**
 * The repositories after a read, each listed one with the time its lists were read from GitHub. A
 * repository whose read failed keeps its earlier tasks only when the failure was passing (timeout,
 * rate limit, network) and the read had reached the same account that read them: another
 * account's tasks, or tasks of an account the read couldn't confirm, are never shown.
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
      repository.viewer !== null &&
      before?.status === 'listed' &&
      before.viewer === repository.viewer
    )
      return { ...before, stale: repository.message }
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
 * The read to make after one answered: reused lists past their freshness are read again in the
 * background, once; a read that wasn't a plain open (Refresh, or that background read) asks none.
 */
export const followingRead = (
  asked: TaskBoardRequest,
  repositories: readonly TaskRepository[]
): TaskBoardRequest | null =>
  asked.reread === 'none' &&
  repositories.some((repository) => repository.status === 'listed' && repository.expired)
    ? { done: asked.done, reread: 'expired' }
    : null

/**
 * What a task's details were read for: the account and field its repository was listed with, and
 * the task's own identity, stage and version. Any change makes them another read.
 */
export const detailsIdentity = (repository: BoardRepository, task: Task): string | null =>
  repository.status === 'listed'
    ? JSON.stringify([
        repository.viewer,
        repository.field,
        taskKey(repository.id, task.number),
        task.stage,
        task.updatedAt
      ])
    : null

/** Details as the board holds them: being read, or the answer. */
export type DetailsState = { status: 'reading' } | TaskDetailsResult

/**
 * The details worth keeping after the board was read: only those read, or being read, for tasks it
 * still lists for the same account, field and version, so what is held never outgrows the board.
 * A failure goes, to be tried again on opening.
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
      ([identity, state]) =>
        listed.has(identity) && (state.status === 'read' || state.status === 'reading')
    )
  )
}
