import type { GitHubAccount } from './github-attention-api'

/**
 * A workflow run's or job's state, from GitHub's status and conclusion. `waiting` is GitHub's own
 * status (a deployment protection rule or timer), never read as an approval; `action-required` is
 * GitHub's conclusion of that name.
 */
export type ActionsState =
  | 'queued'
  | 'waiting'
  | 'running'
  | 'passed'
  | 'failed'
  | 'cancelled'
  | 'skipped'
  | 'neutral'
  | 'action-required'
  | 'stale'

/** One workflow run as GitHub listed it, at the attempt it listed; texts made safe and cut. */
export type ActionsRun = {
  id: number
  /** The run's number in its workflow. */
  number: number
  /** The attempt GitHub listed: the run's latest when the page was read. */
  attempt: number
  workflow: string
  title: string
  /** The event that started it, as GitHub names it (`push`, `schedule`, ...). */
  event: string
  /** GitHub's `head_branch`: a branch or a tag name, not told apart here; null when none. */
  ref: string | null
  /** The commit it ran on, 40 hex digits. */
  sha: string
  state: ActionsState
  createdAt: string
  updatedAt: string
  /** The attempt's page on the account's host, built from the ids read. */
  url: string
}

/** One job of a run's attempt. */
export type ActionsJob = {
  id: number
  name: string
  state: ActionsState
}

/** Why a repository's Actions aren't read: decided in main from what gh and GitHub confirm now. */
export type ActionsRefusal =
  | 'no-gh'
  | 'signed-out'
  | 'accounts-failed'
  /** The account asked for isn't one gh confirms now. */
  | 'account'
  /** Not a repository the account reads health for now: only contributed to, untracked or archived as listed. */
  | 'not-tracked'
  /** GitHub reports it archived. */
  | 'archived'

/** Why a read stopped, in fixed kinds: GitHub's own words are never passed on. */
export type ActionsProblem =
  /** GitHub refused or didn't find it: no access, or renamed, moved or deleted. Which one isn't known. */
  | 'cannot-read'
  /** GitHub names it otherwise now (renamed or moved): nothing read under the old name is shown. */
  | 'moved'
  | 'rate-limited'
  | 'offline'
  | 'failed'
  | 'unknown-form'
  /** The account, its tracking or this page changed while it read: what it read is dropped. */
  | 'changed'

/** Why what a listing shows may not be every run GitHub has, past the pages not read yet. */
export type ActionsGap =
  /** Runs started or reordered between pages: some may be listed twice (shown once) or skipped. */
  | 'drift'
  /** Runs in a form this app doesn't know were left out. */
  | 'malformed'
  /** GitHub lists more than this app reads. */
  | 'limit'

export type ActionsListing =
  | { status: 'refused'; reason: ActionsRefusal }
  | { status: 'problem'; problem: ActionsProblem }
  /** Another request of this page is still under way: nothing was read. */
  | { status: 'busy' }
  | {
      status: 'ready'
      /** The listing this answer belongs to; a newer one replaces it. */
      listing: number
      /** `owner/repo` as GitHub names it now. */
      repository: string
      /** This page's runs; one already listed comes again only at a newer attempt. */
      runs: ActionsRun[]
      /** How many runs GitHub said it has, by the latest page read. */
      total: number
      pages: number
      /** Another page may be read. */
      more: boolean
      gaps: ActionsGap[]
      readAt: string
    }

export type ActionsJobs =
  | { status: 'refused'; reason: ActionsRefusal }
  | { status: 'problem'; problem: ActionsProblem }
  | { status: 'busy' }
  /** The run or attempt isn't one this listing shows now (a newer attempt was listed, say). */
  | { status: 'not-listed' }
  | {
      status: 'ready'
      run: number
      attempt: number
      jobs: ActionsJob[]
      /** How many jobs GitHub said the attempt has. */
      total: number
      /** Jobs in a form this app doesn't know, left out. */
      malformed: number
      readAt: string
    }

/** Runs GitHub is asked for per page, and pages read at most per listing. */
export const ACTIONS_RUNS_PAGE = 20
export const ACTIONS_PAGES_READ = 5
/** Jobs read of an attempt. */
export const ACTIONS_JOBS_READ = 50

/** A repository of an account, as the renderer names it; main decides whether it is read. */
type ActionsTarget = { account: GitHubAccount; repository: string }

export const REPOSITORY_ACTIONS_CHANNELS = {
  open: 'repository-actions:open',
  more: 'repository-actions:more',
  jobs: 'repository-actions:jobs',
  close: 'repository-actions:close'
} as const

export type RepositoryActionsApi = {
  /**
   * Starts a listing of the repository's recent runs, replacing this page's earlier one, and reads
   * its first page. `request` is the page's own number for it (positive, increasing), by which it
   * closes the listing before main has answered.
   */
  openActionsRuns: (target: ActionsTarget, request: number) => Promise<ActionsListing>
  /** Reads the listing's next page; nothing for one that isn't the latest. */
  moreActionsRuns: (listing: number) => Promise<ActionsListing>
  /** Reads the jobs of a run at the attempt the listing shows. */
  readActionsJobs: (listing: number, run: number, attempt: number) => Promise<ActionsJobs>
  /** Forgets the listing the page's `request` started, begun or not, unless a newer one replaced it. */
  closeActionsRuns: (request: number) => Promise<void>
}
