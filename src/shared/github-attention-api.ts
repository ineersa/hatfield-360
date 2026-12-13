/** A `gh` account: the login `gh auth status` reports as active on a GitHub host. */
export type GitHubAccount = { host: string; login: string }

/** Someone who wrote on a pull request, as the queue tells them apart. */
export type AttentionActor = { login: string; kind: 'human' | 'self' | 'bot' }

/** A comment, review or inline review comment on a pull request. */
export type AttentionResponse = {
  /** GitHub's id for it, unique within its pull request. */
  id: string
  actor: AttentionActor
  at: string
  /** Markdown as GitHub stores it, cut at {@link RESPONSE_BODY_LIMIT} characters. */
  body: string
  source: 'comment' | 'review' | 'inline'
  /** A review's verdict; null for comments and reviews that only comment. */
  verdict: 'approved' | 'changes-requested' | null
}

/** The longest body kept of a response; the rest is on GitHub. */
export const RESPONSE_BODY_LIMIT = 4000

export type AttentionGroup = 'needs-you' | 'waiting' | 'quiet'

/** Why a pull request is where it is in the queue, most pressing first. */
export const ATTENTION_REASONS = [
  'changes-requested',
  'new-reply',
  'checks-failing',
  'conflicts',
  'checks-running',
  'approved',
  'awaiting-review',
  'draft'
] as const

export type AttentionReason = (typeof ATTENTION_REASONS)[number]

/**
 * What triage remembers of an item when it is set aside: anything newer than these brings it back.
 * Check runs go by id, so a check that fails again on the same commit is new too.
 */
export type AttentionMarks = {
  /** The newest response from another person that may need an answer (not an approval). */
  responseAt: string | null
  /** The reviews whose request for changes is still current. */
  changeRequests: string[]
  failingChecks: string[]
  conflicting: boolean
}

export type AttentionChecks = {
  state: 'passing' | 'failing' | 'running' | 'none'
  /** Names of the failing checks among those read. */
  failing: string[]
  total: number
  /** The head commit has more checks than were read. */
  partial: boolean
}

/** One entry of the queue: one pull request, by its host, repository and number. */
export type AttentionItem = {
  /** `host/owner/repo#number`: stable for the pull request's life. */
  key: string
  kind: 'pull-request'
  host: string
  /** `owner/repo`. */
  repository: string
  number: number
  title: string
  url: string
  draft: boolean
  reason: AttentionReason
  /** The response the row quotes: the one it is there for, else the latest; null when there are none. */
  quote: AttentionResponse | null
  /** The newest responses read, oldest first. */
  responses: AttentionResponse[]
  /** Older responses or review threads exist beyond those read. */
  responsesPartial: boolean
  checks: AttentionChecks
  /** `unknown` while GitHub is still working it out. */
  mergeable: 'clean' | 'conflicting' | 'unknown'
  approvedBy: string[]
  changesRequestedBy: string[]
  /** Not every reviewer's latest review was read: who requested changes may be unnamed. */
  reviewsPartial: boolean
  /** The latest activity on it: a response or its head commit. */
  activityAt: string
  marks: AttentionMarks
}

export type AttentionTriage = {
  action: 'reviewed' | 'snoozed'
  /** When a snooze ends; null for Reviewed. */
  until: string | null
  marks: AttentionMarks
}

export type AttentionProblem =
  | { kind: 'rate-limited' }
  | { kind: 'offline' }
  | { kind: 'failed'; message: string }

/** One account's queue: what was read last, and how the latest refresh went. */
export type AttentionSource = {
  account: GitHubAccount
  /** When its pull requests were last read; null before the first time. */
  syncedAt: string | null
  /** Why the latest refresh failed; the items are then those of the last one that worked. */
  problem: AttentionProblem | null
  /** How many open pull requests GitHub counted, read or not. */
  total: number
  items: AttentionItem[]
  /** Set-aside items, by key. */
  triage: Record<string, AttentionTriage>
}

export type AttentionView =
  /** No `gh` on the user's shell PATH. */
  | { status: 'no-gh' }
  /** `gh` has no account on github.com or a `<tenant>.ghe.com` host. */
  | { status: 'signed-out' }
  | { status: 'failed'; message: string }
  | {
      status: 'ready'
      sources: AttentionSource[]
      /** `host/owner/repo` of the workspace's repositories with a GitHub origin. */
      workspaceRepositories: string[]
    }

export type TriageAction = 'reviewed' | 'snooze-tomorrow' | 'snooze-week' | 'clear'

type TriageRequest = {
  account: GitHubAccount
  key: string
  action: TriageAction
  /** The marks of the item as shown: what is set aside is only what the user saw. */
  seen: AttentionMarks | null
}

export type TriageResult =
  | { status: 'done'; triage: Record<string, AttentionTriage> }
  /** The pull request has news the user wasn't shown: nothing was set aside. */
  | { status: 'changed' }
  /** gh isn't signed in to that account now, or the pull request left its queue. */
  | { status: 'unavailable' }

export const GITHUB_ATTENTION_CHANNELS = {
  read: 'github-attention:read',
  refresh: 'github-attention:refresh',
  triage: 'github-attention:triage'
} as const

export type GitHubAttentionApi = {
  /** The signed-in accounts and what was read for them last time; reads nothing from GitHub. */
  readAttention: () => Promise<AttentionView>
  /** Reads every account's open pull requests from GitHub again; one refresh per account at a time. */
  refreshAttention: () => Promise<AttentionView>
  /** Sets an item aside or brings it back, on this machine only; returns the account's triage. */
  triageAttention: (request: TriageRequest) => Promise<TriageResult>
}
