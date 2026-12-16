import { realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import { agentFolders, projectRepositories } from '../../shared/project-repositories'
import type { TaskDestination } from '../../shared/task-link-api'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { repositoryId } from './task-board'
import { taskWorkflowSource } from './task-workflow'

/**
 * The folders of the workspace's projects whose own `.hatfield/settings.yaml` names `repository`:
 * each project's folder, its repositories and their working trees, the folders an agent of the
 * project may start in, each once however many paths reach it. The user's own settings don't
 * count: a repository they name for every folder would make every folder a destination. Settings
 * that can't be used name nothing.
 */
export async function taskDestinations(
  repository: string,
  projects: readonly ProjectWorktrees[]
): Promise<TaskDestination[]> {
  const wanted = repository.toLowerCase()
  const destinations: TaskDestination[] = []
  const seen = new Set<string>()
  for (const project of projects) {
    const branches = new Map<string, string | null>()
    for (const each of projectRepositories(project)) {
      if (each.status !== 'git') continue
      for (const tree of each.worktrees) {
        const resolved = await realpath(tree.path).catch(() => null)
        if (resolved !== null) branches.set(resolved, tree.branch)
      }
    }
    // Paths as launches accept them; the project's own folder first, as the workspace names it.
    for (const cwd of new Set([project.folder, ...agentFolders(project)])) {
      const resolved = await realpath(cwd).catch(() => null)
      if (resolved === null || seen.has(resolved)) continue
      seen.add(resolved)
      const source = await taskWorkflowSource(cwd, '').catch(() => null)
      if (source === null || repositoryId(source).toLowerCase() !== wanted) continue
      destinations.push({
        project: project.folder,
        cwd,
        name: basename(cwd),
        branch: branches.get(resolved) ?? null
      })
    }
  }
  return destinations
}
