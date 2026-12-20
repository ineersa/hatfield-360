/** The task workflow's stages the board shows, in board order; CANCELLED tasks are left off. */
export const WORKFLOW_STAGES = ['TODO', 'IN-PROGRESS', 'CODE-REVIEW', 'DONE'] as const

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number]

/** The stages read whenever the board is: Done is read only when shown. */
export const ACTIVE_STAGES = [
  'TODO',
  'IN-PROGRESS',
  'CODE-REVIEW'
] as const satisfies readonly WorkflowStage[]

export type TaskPullRequest = { number: number; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED' }

/**
 * An issue whose workflow field puts it in one of the board's stages, as the board lists it: its
 * body is read only when its details open (readTaskDetails).
 */
export type Task = {
  number: number
  title: string
  /** A short plain-text summary of the body; empty until the body has been read, or when it has none. */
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
  /** False for Done when it wasn't asked for: it holds nothing then. */
  read: boolean
  /** The most recently updated tasks of the stage, at most TASK_STAGE_LIMIT (RECENT_DONE_LIMIT for Done). */
  tasks: Task[]
  /** How many issues the stage holds on GitHub; more than `tasks.length` means some aren't shown. */
  total: number
  /** Of those read, how many were left out: moved to another stage meanwhile, or not in a form to show. */
  dropped: number
}

/** The most tasks read for each active stage of a repository. */
export const TASK_STAGE_LIMIT = 40

/** The most recently updated Done tasks read when Done is shown; the rest are History's. */
export const RECENT_DONE_LIMIT = 20

/** How long a confirmed read's lists are shown without being read again. */
export const TASK_LIST_FRESH_MS = 3 * 60_000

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

/**
 * How a repository came to Tasks besides a workspace project: added there, or imported once from a
 * repository pinned with a workflow field in the GitHub view before projects were Tasks' own.
 */
export type TaskProjectOrigin = 'added' | 'imported'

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
  /**
   * Added to Tasks for the signed-in account `account`, which alone may read it when no workspace
   * project names it; null when only the workspace does.
   */
  added: { origin: TaskProjectOrigin; account: string } | null
} & (
  | {
      status: 'listed'
      /** The signed-in account that read them. */
      viewer: string
      /**
       * What they were read under, as an opaque token: the same only for the same folder, settings,
       * account it was added for, signed-in account and field. Task details are asked for under it.
       */
      confirmation: string
      stages: Record<WorkflowStage, StageTasks>
      /** ISO time the oldest of its lists was read from GitHub; a reuse doesn't renew it. */
      listedAt: string
      /** Lists older than TASK_LIST_FRESH_MS were reused: the board shows them and reads again. */
      expired: boolean
      /** Field options that are no stage; their issues aren't shown. */
      otherOptions: string[]
    }
  | {
      status: 'problem'
      problem: TaskSourceProblem
      message: string
      /** The signed-in account the read had reached, when it got that far. */
      viewer: string | null
      /** The confirmation the read had reached (as `listed`'s), when it got that far. */
      confirmation: string | null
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
  /** Why the projects added to Tasks couldn't be read: the board shows the workspace's alone. */
  projectsProblem: string | null
  /** ISO time it was read. */
  readAt: string
}

export type TaskBoardRequest = {
  /** Read recent Done tasks too. */
  done: boolean
  /**
   * Which confirmed lists are read from GitHub again: none still within TASK_LIST_FRESH_MS
   * (`none`), the expired ones (`expired`), or every one (`all`, Refresh).
   */
  reread: 'none' | 'expired' | 'all'
}

/**
 * A task as the board shows it: its repository and number, and the confirmation, account, field,
 * stage and version it was listed with. Main reads it only while its latest board lists the same.
 */
export type TaskDetailsRequest = {
  repository: string
  number: number
  confirmation: string
  viewer: string
  field: string
  stage: WorkflowStage
  updatedAt: string
}

export type TaskDetailsResult =
  | {
      status: 'read'
      /** The issue body as Markdown, as written, with secrets redacted. */
      body: string
      excerpt: string
    }
  /** It can't be read for the board as it is now: refresh first, or it is no task any more. */
  | { status: 'unavailable'; message: string }
  | { status: 'failed'; message: string }

export const TASK_BOARD_CHANNELS = {
  read: 'task-board:read',
  details: 'task-board:details',
  suggestRepositories: 'task-board:suggest-repositories',
  checkProject: 'task-board:check-project',
  addProject: 'task-board:add-project',
  removeProject: 'task-board:remove-project',
  restoreProject: 'task-board:restore-project'
} as const

/** The repositories suggested for one signed-in account, most recently pushed first. */
export type SuggestedRepositories = {
  host: string
  login: string
  /** As Add project takes them: `owner/repo`, or `host/owner/repo` on a ghe.com tenant. */
  repositories: string[]
  /** The account reads more repositories than were listed. */
  more: boolean
  /** GitHub held some of those asked for back, or they can't be shown. */
  partial: boolean
  /** Why listing stopped before its end. */
  problem: string | null
}

export type TaskRepositorySuggestions =
  | { status: 'listed'; accounts: SuggestedRepositories[] }
  | { status: 'problem'; message: string }

/** A repository to add to Tasks, as typed: `owner/repo`, or `host/owner/repo` for a ghe.com tenant. */
type TaskProjectCheckRequest = { repository: string }

/** What adding a repository would show, as GitHub confirmed it read-only. */
export type TaskProjectPreview = {
  /** Its identity on the board (TaskRepository's `id`). */
  id: string
  host: string
  /** `owner/repo` as typed. */
  name: string
  /** The workflow field found: the workspace's, or the repository's only one that can hold the stages. */
  field: string
  /** Where the field was found: a workspace project's settings, or the repository's issue fields. */
  fieldFrom: 'workspace' | 'repository'
  /** The signed-in account it would be read as, and the only one it is added for. */
  account: string
  /** Workspace projects that already name it: their settings keep applying while they are open. */
  workspace: string[]
}

/** The account GitHub answered as on a host; a null login when none was confirmed signed in. */
export type AnsweringAccount = { host: string; login: string | null }

/** Why a project isn't added, with the account that answered, when GitHub or gh was asked for it. */
type TaskProjectRefusal = { status: 'problem'; message: string; account?: AnsweringAccount }

export type TaskProjectCheck = { status: 'ready'; preview: TaskProjectPreview } | TaskProjectRefusal

/** Adds what a check previewed; main checks it again, and adds it only when it is the same. */
export type TaskProjectAddRequest = { repository: string; field: string; account: string }

export type TaskProjectChange = { status: 'done' } | TaskProjectRefusal

/** An added project to remove from Tasks, for the account gh confirms signed in now: local only. */
type TaskProjectRemoveRequest = { id: string; account: string }

/** A removal done, with the one Undo main holds for it, until another removal or an account change. */
export type TaskProjectRemoval =
  | { status: 'removed'; undo: string }
  | { status: 'problem'; message: string }

/** Undoes the removal main handed out `undo` for. */
type TaskProjectRestoreRequest = { undo: string }

export type TaskBoardApi = {
  /**
   * Reads the workflow tasks of the open workspace's projects, and of the repositories added to
   * Tasks for the signed-in accounts, from GitHub, read-only. Each repository's account, access and field are
   * confirmed first; lists read within TASK_LIST_FRESH_MS for the same confirmation are reused.
   */
  readTaskBoard: (request: TaskBoardRequest) => Promise<TaskBoard>
  /** Reads one task's issue body, for the account and field the board last confirmed. */
  readTaskDetails: (request: TaskDetailsRequest) => Promise<TaskDetailsResult>
  /**
   * Lists repositories the signed-in accounts read on GitHub, for Add project to suggest: bounded,
   * read-only and kept nowhere in main. Which of them has a task workflow only a check tells.
   */
  suggestTaskRepositories: () => Promise<TaskRepositorySuggestions>
  /**
   * Finds a repository's workflow field read-only, for adding it to Tasks: the workspace's, else
   * its one issue field that can hold the stages. Nothing is written anywhere.
   */
  checkTaskProject: (request: TaskProjectCheckRequest) => Promise<TaskProjectCheck>
  /** Adds a repository to Tasks on this machine, for the account that read it; GitHub is unchanged. */
  addTaskProject: (request: TaskProjectAddRequest) => Promise<TaskProjectChange>
  /** Removes an added repository from Tasks on this machine; workspace projects naming it stay. */
  removeTaskProject: (request: TaskProjectRemoveRequest) => Promise<TaskProjectRemoval>
  /** Undoes the latest removal, while its account is still the one gh confirms. */
  restoreTaskProject: (request: TaskProjectRestoreRequest) => Promise<TaskProjectChange>
}
