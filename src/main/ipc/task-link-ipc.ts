import { isTaskRepositoryId, TASK_LINK_CHANNELS } from '../../shared/task-link-api'
import { whileFeatureOn } from '../settings/feature-switch'
import { taskDestinations } from '../tasks/task-destinations'
import { handleTrusted } from './trusted-ipc'
import { workspaceCheckouts } from './workspace-checkouts'

export function registerTaskLinkIpc(): void {
  // Refused while Tasks is off, and when Tasks was turned off while it looked, even if back on.
  handleTrusted(TASK_LINK_CHANNELS.destinations, (_event, repository) =>
    whileFeatureOn('tasks', async () => {
      if (!isTaskRepositoryId(repository)) throw new Error('Invalid task repository.')
      const { generation, checkouts } = await workspaceCheckouts((projects) =>
        taskDestinations(repository, projects)
      )
      return { generation, destinations: checkouts }
    })
  )
}
