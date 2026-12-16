import { isTaskRepositoryId, TASK_LINK_CHANNELS } from '../../shared/task-link-api'
import { worktreeStore } from '../git/worktree-store'
import { taskDestinations } from '../tasks/task-destinations'
import { workspaceStore } from '../workspace/workspace-store'
import { handleTrusted } from './trusted-ipc'
import { worktreesListed } from './worktree-ipc'

export function registerTaskLinkIpc(): void {
  // Only the open workspace's projects, as agent launches accept them; never folders the renderer names.
  handleTrusted(TASK_LINK_CHANNELS.destinations, async (_event, repository) => {
    if (!isTaskRepositoryId(repository)) throw new Error('Invalid task repository.')
    await worktreesListed()
    const workspace = await workspaceStore.view()
    const folders = new Set(
      workspace.folders.filter((folder) => !folder.missing).map((folder) => folder.path)
    )
    const projects = worktreeStore.view().filter((project) => folders.has(project.folder))
    const destinations = await taskDestinations(repository, projects)
    if ((await workspaceStore.view()).terminalGeneration !== workspace.terminalGeneration)
      throw new Error('The workspace has changed.')
    return { generation: workspace.terminalGeneration, destinations }
  })
}
