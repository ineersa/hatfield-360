import type { AttentionProblem, GitHubAccount } from './github-attention-api'

/** One check on a default branch's HEAD commit, as GitHub's rollup counts it. */
export type HeadCheckState = 'failed' | 'cancelled' | 'running' | 'passed' | 'skipped' | 'unknown'

/** A check on HEAD that didn't pass: an Actions workflow run's job, another app's check, or a commit status. */
export type HeadCheck = {
  kind: 'actions' | 'check' | 'status'
  name: string
  state: Exclude<HeadCheckState, 'passed' | 'skipped'>
  /** The Actions run, or the commit's page on the account's host; never a check provider's own link. */
  url: string
}

/**
 * The verdict on HEAD's checks. `failing`: a check read failed. `unknown`: the rollup reports a
 * failure no check read confirms, or success without a passing check among those read. `cancelled`
 * only when every check that didn't pass was read and cancelled. `none`: no checks reported, which
 * says nothing of whether Actions is on. `skipped`: every check read was skipped or neutral.
 */
export type HeadChecksState =
  | 'failing'
  | 'unknown'
  | 'cancelled'
  | 'running'
  | 'none'
  | 'skipped'
  | 'passing'

export type HeadChecks = {
  state: HeadChecksState
  /** Checks on HEAD, read or not. */
  total: number
  /** HEAD has more checks than were read. */
  partial: boolean
  /** How many checks read passed. */
  passed: number
  /** The checks read that didn't pass, failures first. */
  problems: HeadCheck[]
}

type DefaultBranch = {
  name: string
  oid: string
  committedAt: string
  /** The HEAD commit's page. */
  url: string
  checks: HeadChecks
}

/** GitHub's latest release: published, neither a draft nor a prerelease. */
export type LatestRelease = {
  tag: string
  name: string
  publishedAt: string
  /** The release's page, when GitHub's link is the one expected; null otherwise. */
  url: string | null
}

export type RepositoryHealth = {
  /** `owner/repo` as GitHub names it. */
  repository: string
  archived: boolean
  issuesEnabled: boolean
  openPullRequests: number
  openIssues: number
  /** Null for a repository without a default branch (nothing pushed yet). */
  branch: DefaultBranch | null
  release: LatestRelease | null
}

/** A repository whose default branch the account reads: owned or pinned. */
export type HealthEntry = {
  /** `owner/repo`. */
  repository: string
  /** When it was last read; null before the first time. */
  readAt: string | null
  /** As last read; null before a read that worked. */
  health: RepositoryHealth | null
  /** Why the latest read didn't read it, in the app's words; `health` is then the earlier one, unconfirmed. */
  problem: string | null
}

/** One account's default branches, as last read. */
export type RepositoryHealthSource = {
  account: GitHubAccount
  /** When the last refresh finished; null before the first. */
  syncedAt: string | null
  /** Why the latest refresh failed; the entries are then those of earlier reads, unconfirmed. */
  problem: AttentionProblem | null
  entries: HealthEntry[]
  /** Repositories past the most read per refresh, not read. */
  unread: number
}

export type RepositoryHealthView =
  | { status: 'no-gh' }
  | { status: 'signed-out' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; sources: RepositoryHealthSource[] }

/** The most repositories one refresh reads per account, in batches of 10. */
export const HEALTH_READ_LIMIT = 100

/** A release this recent is listed under Recent releases. */
export const RECENT_RELEASE_DAYS = 30

export const REPOSITORY_HEALTH_CHANNELS = {
  read: 'repository-health:read',
  refresh: 'repository-health:refresh'
} as const

export type RepositoryHealthApi = {
  /** The default branches as last read, for the accounts gh confirms now; reads nothing from GitHub. */
  readRepositoryHealth: () => Promise<RepositoryHealthView>
  /** Reads the owned and pinned repositories' default branches again, at most {@link HEALTH_READ_LIMIT}. */
  refreshRepositoryHealth: () => Promise<RepositoryHealthView>
}
