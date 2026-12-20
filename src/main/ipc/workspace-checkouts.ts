import type { ProjectWorktrees } from '../../shared/worktree-api'
import { worktreeStore } from '../git/worktree-store'
import { workspaceStore } from '../workspace/workspace-store'
import { worktreesListed } from './worktree-ipc'

/**
 * Looks for checkouts among the open workspace's projects, as agent launches accept them, never
 * folders the renderer names. Refused when another workspace opened meanwhile.
 */
export async function workspaceCheckouts<T>(
  find: (projects: ProjectWorktrees[]) => Promise<T[]>
): Promise<{ generation: number; checkouts: T[] }> {
  await worktreesListed()
  const { folders, terminalGeneration } = await workspaceStore.view()
  const present = new Set(folders.filter((folder) => !folder.missing).map((folder) => folder.path))
  const checkouts = await find(
    worktreeStore.view().filter((project) => present.has(project.folder))
  )
  if ((await workspaceStore.view()).terminalGeneration !== terminalGeneration)
    throw new Error('The workspace has changed.')
  return { generation: terminalGeneration, checkouts }
}
