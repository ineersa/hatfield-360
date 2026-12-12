import type { TerminalSession } from './terminal-api'

/** How a file differs from HEAD, as the commit panel shows it. */
export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted'

export type ChangedFile = {
  /** Relative to the group's `root`, with `/` separators, as git prints it: what commit and rollback take. */
  path: string
  /** `path` joined to the group's `root`, for opening the file in the editor. */
  absolutePath: string
  /** Where a renamed file came from (relative to `root`); null for every other kind. */
  originalPath: string | null
  kind: ChangeKind
  /**
   * An untracked nested repository or linked worktree inside the root, which git lists as one
   * folder (`path` without git's trailing slash): it can be ignored or deleted, not added.
   */
  nestedRepository: boolean
  /**
   * An untracked folder holding nothing tracked, which git lists as one entry (`path` without the
   * trailing slash): `listUntrackedFolder` says what is in it. Added, ignored or deleted as a whole.
   */
  folder: boolean
}

/** What is in an untracked folder, one level: subfolders first, then files, in git's order. */
export type UntrackedListing = {
  /** At most `UNTRACKED_LISTING_LIMIT`; files ignored by .gitignore and empty folders are left out. */
  entries: ChangedFile[]
  /** Entries past the limit, not listed. */
  more: number
}

/** The most entries one untracked folder listing holds. */
export const UNTRACKED_LISTING_LIMIT = 1000

/** What git is in the middle of: a commit then concludes a merge, cherry-pick or revert; a rebase is finished in a terminal. */
export type GitOperation = 'merge' | 'cherry-pick' | 'revert' | 'rebase'

/** A merge, cherry-pick, revert or rebase waiting to be concluded or aborted. */
export type GitOperationState = {
  kind: GitOperation
  /** A merge's branch (`origin/main`) when exactly one branch points at what is merged; else null. */
  merging: string | null
  /** The message git prepared for concluding it (MERGE_MSG without its comments); null for a rebase or when git wrote none. */
  message: string | null
  /** Conflicted files still holding conflict markers: what the commit waits for. */
  conflicts: number
}

type SourceControlGroupBase = {
  /** The workspace project folder the group belongs to. */
  project: string
  /** The working tree's top folder: what every request names. The project folder itself when it isn't usable git. */
  root: string
  /** The root folder's name. */
  name: string
  /** A linked worktree (`git worktree add`) or another working tree of the project's repository, not the project folder. */
  worktree: boolean
  /** The root of the group of the repository's own working tree, which a linked worktree is listed under; null for that one. */
  parent: string | null
}

/** One repository or worktree of the open workspace and its uncommitted changes. */
export type SourceControlGroup =
  | (SourceControlGroupBase & {
      status: 'git'
      /** Short branch name; null when HEAD is detached. A repository without commits has its branch here too. */
      branch: string | null
      /** The upstream (`origin/main`), or null when the branch has none. */
      upstream: string | null
      /** Commits not yet pushed and not yet pulled; both null without an upstream. */
      ahead: number | null
      behind: number | null
      /** A merge, cherry-pick, revert or rebase waiting to be concluded; null when none is. */
      operation: GitOperationState | null
      /**
       * Untracked files in tracked folders are listed one by one; a folder holding nothing tracked
       * (or a nested repository) is one entry.
       */
      files: ChangedFile[]
    })
  | (SourceControlGroupBase & { status: 'not-git' })
  | (SourceControlGroupBase & { status: 'error'; message: string })

/**
 * The outcome of a git command run for the user. `output` is everything git (and any hook) printed,
 * stdout and stderr in the order they arrived, unedited: show it as it is.
 */
export type GitOutcome =
  | { ok: true; output: string }
  /** `cancelled`: stopped by `cancelSourceControlAction`, along with everything git had started. */
  | { ok: false; output: string; cancelled?: true }

type CommitRequest = {
  root: string
  /**
   * Paths (`ChangedFile.path`) committed as they are in the working tree, whatever the index holds.
   * An untracked path is refused (`{ ok: false }`) until it is added to version control. During a
   * merge, cherry-pick or revert they are staged and the whole index is committed, concluding it;
   * during a rebase the commit is refused.
   */
  paths: string[]
  message: string
  /** Replaces the last commit: with no paths only its message changes. */
  amend: boolean
}

/**
 * `review`: uncommitted changes; `log`: history; `stash`: one stash; `branch`: the current branch's
 * commits on top of a base; `pull-request`: a GitHub pull request.
 */
export type HunkKind = 'review' | 'log' | 'stash' | 'branch' | 'pull-request'

type HunkLaunchRequest = {
  root: string
  kind: HunkKind
  /**
   * What `stash`, `branch` and `pull-request` show: the stash's commit (`StashEntry.id`), the base
   * branch, or the pull request's number.
   */
  target?: string
  /** A review's file (`ChangedFile.path`) hunk shows first, once it has read the changes. */
  file?: string
  cols: number
  rows: number
}

/** A terminal running hunk in the root, or `missing` when no `hunk` is on the user's shell PATH. */
export type HunkLaunch = { status: 'started'; terminal: TerminalSession } | { status: 'missing' }

/**
 * A changed file's two sides, as the Git view's own diff shows it without hunk: HEAD's text (empty
 * for an added or untracked file) and the working tree's (empty for a deleted one). A binary or
 * too large file, or one that isn't a file, is said instead.
 */
export type ChangeDiff =
  | { status: 'text'; original: string; modified: string }
  | { status: 'binary' }
  | { status: 'too-large'; size: number }
  | { status: 'unavailable'; reason: string }

/** A pull request tab's GitHub discussion, as loaded into its hunk. */
export type PullRequestComments =
  | {
      status: 'loaded'
      /** Unresolved review threads shown on their lines. */
      threads: number
      /** Comments on the pull request itself, shown on the first hunk. */
      conversation: number
      /** Unresolved threads and comments hunk has no place for: outdated, or off the diff. */
      notShown: number
    }
  | { status: 'failed'; message: string }

export type PullRequestPublish =
  | {
      status: 'published'
      /** Comments posted: a review's new threads count one each. */
      posted: number
      /** The user's notes that couldn't be posted: not on a line. */
      unplaced: number
      comments: PullRequestComments
    }
  | { status: 'nothing'; unplaced: number }
  /** Some or all posts failed; `posted` went through and are out of hunk. */
  | { status: 'failed'; message: string; posted: number; comments: PullRequestComments | null }
/** A hunk tab's live session, and the unanswered `?` questions in the hunk selected in it. */
export type HunkSessionView =
  | { session: null }
  | { session: string; hunk: HunkPlace | null; questions: number; reason: string | null }

/** The hunk selected in hunk's view: where Ask in Chat looks for questions. */
export type HunkPlace = {
  /** As hunk shows it: relative to the tab's repository. */
  filePath: string
  hunkIndex: number
  /** How many hunks the file has; null when hunk didn't say. */
  hunkCount: number | null
  /** Its lines in the new version, or in the old one for a deletion. */
  lines: readonly [number, number] | null
}

/** A file to show in the editor, as `o` in a hunk tab asked: the line under hunk's marker. */
export type HunkOpenTarget = { path: string; line: number }

/** Show in hunk: the hunk tab now showing the line, or why none does. */
export type HunkShow = { status: 'shown'; terminalId: string } | { status: 'none'; reason: string }

/** A thread of hunk review notes, at the line of the file it ends on. */
export type HunkEditorNote = {
  line: number
  /** Oldest first: the user's notes and agents' replies. */
  notes: readonly { by: 'user' | 'agent'; author: string | null; text: string }[]
}

/** Add review note: the hunk tab that has it, no hunk session for the file to put it in, or why hunk refused it. */
export type HunkNoteAdd =
  | { status: 'added'; terminalId: string }
  | { status: 'no-session' }
  | { status: 'failed'; reason: string }

/** Ask Agent: how many of the selected hunk's questions got an answer in hunk, or why none. */
export type HunkAnswers =
  | { status: 'answered'; count: number; asked: number }
  | { status: 'none'; reason: string }
  | { status: 'failed'; message: string }

export const SOURCE_CONTROL_CHANNELS = {
  status: 'source-control:status',
  commit: 'source-control:commit',
  lastCommitMessage: 'source-control:last-commit-message',
  push: 'source-control:push',
  pull: 'source-control:pull',
  rollback: 'source-control:rollback',
  fetch: 'source-control:fetch',
  addUntracked: 'source-control:add-untracked',
  listUntrackedFolder: 'source-control:list-untracked-folder',
  ignoreUntracked: 'source-control:ignore-untracked',
  abortOperation: 'source-control:abort-operation',
  launchHunk: 'source-control:launch-hunk',
  hunkNoteCount: 'source-control:hunk-note-count',
  loadPullRequestComments: 'source-control:load-pull-request-comments',
  publishPullRequestNotes: 'source-control:publish-pull-request-notes',
  hunkSession: 'source-control:hunk-session',
  answerHunkQuestions: 'source-control:answer-hunk-questions',
  openFromHunk: 'source-control:open-from-hunk',
  showInHunk: 'source-control:show-in-hunk',
  openHunkSelection: 'source-control:open-hunk-selection',
  hunkNotesInFile: 'source-control:hunk-notes-in-file',
  addHunkNote: 'source-control:add-hunk-note',
  showFileInHunk: 'source-control:show-file-in-hunk',
  changeDiff: 'source-control:change-diff',
  cancel: 'source-control:cancel'
} as const

export type SourceControlApi = {
  /** Every git project and worktree of the open workspace, in workspace order, read now. */
  getSourceControlStatus: () => Promise<SourceControlGroup[]>
  /** Hooks run; a failing hook or commit comes back as `{ ok: false }` with git's output. */
  commitChanges: (request: CommitRequest) => Promise<GitOutcome>
  /** The last commit's full message, or null when the branch has no commits yet. */
  getLastCommitMessage: (root: string) => Promise<string | null>
  /** Pushes the current branch, setting its upstream on the remote when it has none. */
  pushBranch: (root: string) => Promise<GitOutcome>
  pullBranch: (root: string) => Promise<GitOutcome>
  /**
   * Restores paths to HEAD (both sides of a rename; a file added since is deleted). An untracked
   * path is refused: HEAD has nothing to return it to.
   */
  rollbackChanges: (root: string, paths: string[]) => Promise<GitOutcome>
  /** `git fetch` in the root, so its ahead/behind counts catch up with the remote. */
  fetchRemote: (root: string) => Promise<GitOutcome>
  /**
   * What is untracked in a folder of the root (`ChangedFile.folder`, or one inside it), one level;
   * a path outside the root is refused.
   */
  listUntrackedFolder: (root: string, path: string) => Promise<UntrackedListing>
  /**
   * `git add` for untracked files and folders (`ChangedFile.path`, also of a folder listing); a
   * folder adds every file in it that isn't ignored, leaving nested repositories out. Any other
   * path, or a nested repository, is refused before git runs.
   */
  addUntrackedFiles: (root: string, paths: string[]) => Promise<GitOutcome>
  /**
   * Appends a pattern matching exactly this untracked file or folder (a nested repository as a
   * folder) to the root's .gitignore, creating it if missing; any other path is refused.
   */
  ignoreUntrackedFile: (root: string, path: string) => Promise<void>
  /**
   * `git <operation> --abort` in the root: a merge, cherry-pick or revert puts back the files it
   * changed, a rebase returns the branch and working tree to where they were. Refused before git
   * runs when nothing is in progress or another operation than `operation` is.
   */
  abortGitOperation: (root: string, operation: GitOperation) => Promise<GitOutcome>
  /**
   * Stops the commit, push, pull, fetch, rollback, add, abort or branch action this window is running, with its hooks and
   * ssh; that call resolves `{ ok: false, cancelled: true }`. Nothing running: nothing happens.
   */
  cancelSourceControlAction: () => Promise<void>
  /**
   * `hunk diff --watch --exclude-untracked HEAD` (review: every tracked change the Commit panel
   * lists, staged or not; the empty tree before the first commit), `hunk log` or `hunk stash show` for one stash, in a terminal
   * driven by the terminal API.
   */
  launchHunk: (request: HunkLaunchRequest) => Promise<HunkLaunch>
  /** How many review notes the hunk in that terminal holds: hunk keeps them only while it runs. */
  hunkNoteCount: (terminalId: string) => Promise<number>
  /**
   * Loads a pull request tab's unresolved GitHub threads and comments into its hunk, in place of
   * those loaded before; waits for hunk to start.
   */
  loadPullRequestComments: (terminalId: string) => Promise<PullRequestComments>
  /** Posts a pull request tab's notes typed in hunk to GitHub, as the signed-in gh user. */
  publishPullRequestNotes: (terminalId: string) => Promise<PullRequestPublish>
  /** The hunk session in that terminal (null before hunk starts or after it quits). */
  hunkSession: (terminalId: string) => Promise<HunkSessionView>
  /** Has an agent answer the questions in the hunk selected in that terminal's hunk, in hunk. */
  answerHunkQuestions: (terminalId: string) => Promise<HunkAnswers>
  /**
   * Moves the first of these hunk tabs whose review has the file to `line` (or the file's nearest
   * hunk), as `hunk session navigate` does.
   */
  showInHunk: (path: string, line: number, terminalIds: string[]) => Promise<HunkShow>
  /**
   * Opens the file selected in that terminal's hunk in the editor, at its selected hunk (hunk tells
   * only `o` its exact line); why it can't, or null.
   */
  openHunkSelection: (terminalId: string) => Promise<string | null>
  /** The review notes on the file in these hunk tabs' sessions. */
  hunkNotesInFile: (path: string, terminalIds: string[]) => Promise<HunkEditorNote[]>
  /**
   * Writes a review note on lines `from`–`to` of the file into the first of these hunk tabs with a
   * session, at `to`, as `hunk session comment add` does.
   */
  addHunkNote: (
    path: string,
    lines: { from: number; to: number },
    text: string,
    terminalIds: string[]
  ) => Promise<HunkNoteAdd>
  /**
   * Moves that terminal's hunk to a changed file of its repository (`ChangedFile.path`), at its
   * first hunk, as `hunk session navigate` does.
   */
  showFileInHunk: (terminalId: string, path: string) => Promise<HunkShow>
  /** A changed file of the working tree at `root` (`ChangedFile.path`), HEAD's text against the file's. */
  getChangeDiff: (root: string, path: string) => Promise<ChangeDiff>
  /** `o` (Open in Hatfield) in a hunk tab: the file and line it asks the editor to show. */
  subscribeHunkOpen: (callback: (target: HunkOpenTarget) => void) => () => void
}
