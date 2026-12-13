import { projectRepositories } from '../../../shared/project-repositories'
import type { TaskRepository } from '../../../shared/task-board-api'
import type { WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'

/** A repository on the board, with when its tasks were read; `stale` says why a later read failed. */
export type BoardRepository = TaskRepository & { readAt: number | null; stale?: string }

/**
 * The repositories after a read at `readAt`. A repository whose read failed keeps its earlier tasks
 * only when the failure was passing (timeout, rate limit, network) and the read had reached the
 * same account that read them: another account's tasks, or tasks of an account the read couldn't
 * confirm, are never shown.
 */
export function syncedRepositories(
  next: readonly TaskRepository[],
  earlier: readonly BoardRepository[],
  readAt: number
): BoardRepository[] {
  return next.map((repository) => {
    if (repository.status === 'listed') return { ...repository, readAt }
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
