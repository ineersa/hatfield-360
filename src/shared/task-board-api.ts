/** The task workflow's stages the board shows, in board order; CANCELLED tasks are left off. */
export const WORKFLOW_STAGES = ['TODO', 'IN-PROGRESS', 'CODE-REVIEW', 'DONE'] as const

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number]

export type TaskPullRequest = { number: number; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED' }

/** An issue whose workflow field puts it in one of the board's stages. */
export type Task = {
  number: number
  title: string
  /** The issue body as Markdown, as written. */
  body: string
  /** A short plain-text summary from the body's first paragraph; empty when it has none. */
  excerpt: string
  url: string
  /** GitHub's own state: a closed issue can still be in an active stage. */
  closed: boolean
  /** ISO time of the last change. */
  updatedAt: string
  stage: WorkflowStage
  author: string | null
  assignees: string[]
  /** Pull requests that close it, as GitHub links them. */
  pullRequests: TaskPullRequest[]
  /** Branches GitHub links to it (Development). */
  branches: string[]
}

export type StageTasks = {
  /** The most recently updated tasks of the stage, at most TASK_STAGE_LIMIT. */
  tasks: Task[]
  /** How many issues the stage holds on GitHub; more than `tasks.length` means some aren't shown. */
  total: number
  /** Of those read, how many were left out: moved to another stage meanwhile, or not in a form to show. */
  dropped: number
}

/** The most tasks read for each stage of a repository. */
export const TASK_STAGE_LIMIT = 40

/** Why a configured repository's tasks couldn't be read. */
export type TaskSourceProblem =
  /** No `gh` on the user's shell PATH. */
  | 'no-gh'
  | 'signed-out'
  /** The repository, or its issue fields, can't be read with the signed-in account. */
  | 'inaccessible'
  /** No issue field has the configured name. */
  | 'no-field'
  /** More than one issue field has the configured name. */
  | 'ambiguous-field'
  /** The field isn't single-select, or lacks a stage among its options. */
  | 'unsupported-field'
  /** A passing failure (timeout, rate limit, network, server error) that says nothing about the account. */
  | 'unavailable'
  /** The account changed between the reads of one refresh. */
  | 'account-changed'
  | 'failed'

/** A task repository named by the workspace's projects, and its tasks or why there are none. */
export type TaskRepository = {
  /** `owner/repo`, with its host first when it isn't github.com: the repository's identity. */
  id: string
  /** The repository's name, or `owner/repo` when two repositories share a name. */
  name: string
  url: string
  /** The workflow field's name. */
  field: string
  /** The workspace projects that name it: a linked worktree names its repository's. */
  projects: string[]
  /** Pinned in the GitHub view with this workflow field; none of the workspace's may name it. */
  pinned: boolean
} & (
  | {
      status: 'listed'
      /** The signed-in account that read them. */
      viewer: string
      stages: Record<WorkflowStage, StageTasks>
      /** Field options that are no stage; their issues aren't shown. */
      otherOptions: string[]
    }
  | {
      status: 'problem'
      problem: TaskSourceProblem
      message: string
      /** The signed-in account the read had reached, when it got that far. */
      viewer: string | null
    }
)

/** A workspace project with no usable task workflow configuration. */
export type UnconfiguredProject = {
  name: string
  /** Null when the project simply has no task workflow; else why its configuration can't be used. */
  problem: string | null
}

export type TaskBoard = {
  repositories: TaskRepository[]
  unconfigured: UnconfiguredProject[]
  /** ISO time it was read. */
  readAt: string
}

export const TASK_BOARD_CHANNELS = {
  read: 'task-board:read'
} as const

export type TaskBoardApi = {
  /**
   * Reads the workflow tasks of the open workspace's projects, and of repositories pinned with a
   * workflow field, from GitHub, read-only.
   */
  readTaskBoard: () => Promise<TaskBoard>
}
