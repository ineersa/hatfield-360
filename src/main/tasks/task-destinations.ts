import type { AgentCheckout } from '../../shared/agent-checkout'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { projectCheckouts } from '../git/project-checkouts'
import { repositoryId } from './task-board'
import { taskWorkflowSource } from './task-workflow'

/**
 * The folders of the workspace's projects whose own `.hatfield/settings.yaml` names `repository`.
 * The user's own settings don't count: a repository they name for every folder would make every
 * folder a destination. Settings that can't be used name nothing.
 */
export async function taskDestinations(
  repository: string,
  projects: readonly ProjectWorktrees[]
): Promise<AgentCheckout[]> {
  const wanted = repository.toLowerCase()
  const found = await projectCheckouts(projects, async (cwd) => {
    const source = await taskWorkflowSource(cwd, '').catch(() => null)
    return source !== null && repositoryId(source).toLowerCase() === wanted ? source : null
  })
  return found.map(({ checkout }) => checkout)
}
