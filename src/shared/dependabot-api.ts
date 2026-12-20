import type { AttentionProblem, GitHubAccount } from './github-attention-api'

/** GitHub's advisory severities, most pressing first. */
export const DEPENDABOT_SEVERITIES = ['critical', 'high', 'moderate', 'low'] as const

export type DependabotSeverity = (typeof DEPENDABOT_SEVERITIES)[number]

/** A field of an alert that GitHub can state in a form this app doesn't show. */
export type DependabotUnshownField = 'manifest' | 'vulnerableRange' | 'firstPatched'

/** One open Dependabot alert, as far as GitHub confirmed it: a field it left out is null. */
export type DependabotAlert = {
  /** The alert's number in its repository. */
  number: number
  /** The advisory's GHSA id. */
  advisory: string
  /** The advisory's summary, made safe and cut short. */
  summary: string
  severity: DependabotSeverity
  /** GitHub's ecosystem name (`NPM`, `PIP`, ...). */
  ecosystem: string
  package: string
  /** The manifest the dependency is in, as GitHub names it. */
  manifest: string | null
  scope: 'runtime' | 'development' | null
  /** Null when GitHub couldn't tell or didn't say. */
  relationship: 'direct' | 'transitive' | null
  /** The versions the advisory says are vulnerable; not the version installed. */
  vulnerableRange: string | null
  /** The first version the advisory lists as patched; null when it lists none. */
  firstPatched: string | null
  /**
   * Fields GitHub stated in a form this app doesn't show: null here, but never "not stated", so a
   * patch it listed is never taken for none.
   */
  unshown: DependabotUnshownField[]
  createdAt: string
  /** The alert's page on the account's host, built by the app. */
  url: string
}

/**
 * How much of a repository's open alerts the latest read confirms:
 * - `checked`: every open alert was read, so none past those shown (none at all is a confirmed zero);
 * - `partial`: some were read, not all, or the answer had gaps: what shows isn't everything;
 * - `not-enabled`: GitHub said alerts are off for it;
 * - `no-access`: GitHub refused the account its alerts;
 * - `unavailable`: the read failed or said nothing certain;
 * - `skipped`: past the most a refresh reads;
 * - `unread`: not read since the view opened.
 */
export type DependabotCoverage =
  | 'checked'
  | 'partial'
  | 'not-enabled'
  | 'no-access'
  | 'unavailable'
  | 'skipped'
  | 'unread'

export type DependabotRepository = {
  /** `owner/repo` as GitHub names it. */
  repository: string
  /** GitHub's id for the repository, from the same answer; null when it had none fit to keep. */
  id: string | null
  coverage: DependabotCoverage
  /** How many open alerts GitHub counted; null when it didn't say. */
  total: number | null
  /** The alerts read; empty unless `checked` or `partial`. */
  alerts: DependabotAlert[]
}

/** A local snooze of one alert, kept in memory until it ends or the app quits. */
export type DependabotSnooze = {
  until: string
  advisory: string
  severity: DependabotSeverity
}

/** One account's alerts, as last read since the app started. */
export type DependabotSource = {
  account: GitHubAccount
  /** When the latest refresh finished; null before the first. */
  syncedAt: string | null
  /** Why the latest refresh failed: nothing it read is shown. */
  problem: AttentionProblem | null
  /** The account's owned and pinned repositories, in the order read. */
  repositories: DependabotRepository[]
  /** By `owner/repo#number`, in lower case. */
  snoozes: Record<string, DependabotSnooze>
}

export type DependabotView =
  | { status: 'no-gh' }
  | { status: 'signed-out' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; sources: DependabotSource[] }

/** One alert as it was shown when it was snoozed: a new alert, advisory or higher severity isn't. */
type SnoozedAlert = { number: number; advisory: string; severity: DependabotSeverity }

type SnoozeRequest = {
  account: GitHubAccount
  /** `owner/repo`. */
  repository: string
  alerts: SnoozedAlert[]
  /** Snooze until tomorrow morning, or bring them back. */
  action: 'snooze' | 'restore'
}

export type DependabotSnoozeResult =
  | { status: 'done'; snoozes: Record<string, DependabotSnooze> }
  /** gh isn't signed in to that account now, or the alerts aren't the ones read. */
  | { status: 'unavailable' }

/** The most alerts read per repository; past this, it reads as partial. */
export const DEPENDABOT_ALERTS_READ = 100

export const DEPENDABOT_CHANNELS = {
  read: 'dependabot:read',
  refresh: 'dependabot:refresh',
  snooze: 'dependabot:snooze'
} as const

export type DependabotApi = {
  /** The alerts read since the app started, for the accounts and repositories gh confirms now. */
  readDependabot: () => Promise<DependabotView>
  /** Reads open alerts of the owned and pinned repositories again; read-only on GitHub. */
  refreshDependabot: () => Promise<DependabotView>
  /** Snoozes alerts until tomorrow, or brings them back; in memory on this machine only. */
  snoozeDependabot: (request: SnoozeRequest) => Promise<DependabotSnoozeResult>
}
