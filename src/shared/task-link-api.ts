/** A local folder an agent for a task's repository can start in: its project and working tree. */
export type TaskDestination = {
  /** The workspace project folder, as agent launches name it. */
  project: string
  /** The folder the agent starts in: the project's own repository folder or one of its working trees. */
  cwd: string
  /** The folder's name. */
  name: string
  /** Its branch, when git lists one. */
  branch: string | null
}

/** The destinations of one repository in the workspace whose terminals are of `generation`. */
type TaskDestinations = { generation: number; destinations: TaskDestination[] }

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
