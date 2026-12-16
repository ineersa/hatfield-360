import { basename } from 'node:path'
import { agentFolders, projectRepositories } from '../../shared/project-repositories'
import type { TaskDestination } from '../../shared/task-link-api'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { repositoryId } from './task-board'
import { taskWorkflowSource } from './task-workflow'

/**
 * The folders of the workspace's projects whose task workflow settings name `repository`: each
 * project's own folder, its repositories and their working trees, the folders an agent of the
 * project may start in. Settings that can't be used name nothing.
 */
export async function taskDestinations(
  repository: string,
  projects: readonly ProjectWorktrees[],
  home?: string
): Promise<TaskDestination[]> {
  const wanted = repository.toLowerCase()
  const destinations: TaskDestination[] = []
  for (const project of projects) {
    const trees = projectRepositories(project).flatMap((each) =>
      each.status === 'git' ? each.worktrees : []
    )
    for (const cwd of new Set([project.folder, ...agentFolders(project)])) {
      const source = await taskWorkflowSource(cwd, home).catch(() => null)
      if (source === null || repositoryId(source).toLowerCase() !== wanted) continue
      destinations.push({
        project: project.folder,
        cwd,
        name: basename(cwd),
        branch: trees.find((tree) => tree.path === cwd)?.branch ?? null
      })
    }
  }
  return destinations
}
