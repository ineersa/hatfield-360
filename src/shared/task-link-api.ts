import type { AgentCheckout } from './agent-checkout'

/** The destinations of one repository in the workspace whose terminals are of `generation`. */
type TaskDestinations = { generation: number; destinations: AgentCheckout[] }

/** A task repository's identity as the board gives it: `owner/repo`, or `host/owner/repo` off github.com. */
export const isTaskRepositoryId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 300 &&
  /^(?:[a-z0-9-]+\.ghe\.com\/)?[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(value)

export const TASK_LINK_CHANNELS = {
  destinations: 'task-link:destinations'
} as const

export type TaskLinkApi = {
  /**
   * The workspace folders whose own task workflow settings name the repository, read locally;
   * empty when none does. Nothing is asked of GitHub.
   */
  taskDestinations: (repository: string) => Promise<TaskDestinations>
}
