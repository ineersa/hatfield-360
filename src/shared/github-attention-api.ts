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

/** `uncertain`: issues that may be workflow tasks; never counted as needing the user. */
export type AttentionGroup = 'needs-you' | 'waiting' | 'quiet' | 'uncertain'

/** Why an item is where it is in the queue, most pressing first. */
export const ATTENTION_REASONS = [
  'changes-requested',
  'new-reply',
  /** An issue opened on a tracked repository since it was first read. */
  'new-issue',
  'checks-failing',
  'conflicts',
  /** An issue opened in the 7 days before the repository was first read: the baseline, not new. */
  'recent-issue',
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

/**
 * What a commit's checks show, by the evidence read (the rules are in `check-evidence`):
 * `none` when no checks are reported, which says nothing of whether Actions is on.
 */
export type ChecksVerdict =
  | 'failing'
  | 'unknown'
  | 'cancelled'
  | 'running'
  | 'none'
  | 'skipped'
  | 'passing'

export type AttentionChecks = {
  state: 'passing' | 'failing' | 'running' | 'none'
  /** Names of the failing checks among those read. */
  failing: string[]
  total: number
  /** The head commit has more checks than were read. */
  partial: boolean
  /** The checks judged on the evidence read; `state` is the rollup's own word. */
  verdict: ChecksVerdict
}

/** What every entry of the queue has, pull request or issue. */
type AttentionEntry = {
  /** `host/owner/repo#number`: stable for the item's life; pull requests and issues share numbers. */
  key: string
  /** GitHub's id for it, which a rename or a reused name doesn't change; null when read before ids were kept. */
  id: string | null
  /** GitHub's id for its repository; null when read before ids were kept. */
  repositoryId: string | null
  host: string
  /** `owner/repo`. */
  repository: string
  number: number
  title: string
  url: string
  reason: AttentionReason
  /** The response the row quotes: the one it is there for, else the latest; null when there are none. */
  quote: AttentionResponse | null
  /** The newest responses read, oldest first; an issue's load with its details. */
  responses: AttentionResponse[]
  /** Older responses exist beyond those read. */
  responsesPartial: boolean
  /** The latest activity on it from a person, or a pull request's head commit. */
  activityAt: string
  marks: AttentionMarks
}

/** One of the account's open pull requests. */
export type PullRequestItem = AttentionEntry & {
  kind: 'pull-request'
  draft: boolean
  checks: AttentionChecks
  /** `unknown` while GitHub is still working it out. */
  mergeable: 'clean' | 'conflicting' | 'unknown'
  approvedBy: string[]
  changesRequestedBy: string[]
  /** Not every reviewer's latest review was read: who requested changes may be unnamed. */
  reviewsPartial: boolean
}

/**
 * An open issue on a tracked repository that its task workflow doesn't hold: an ordinary report,
 * or one whose workflow membership couldn't be told (`uncertain`), which is never called new.
 */
export type IssueItem = AttentionEntry & {
  kind: 'issue'
  author: string | null
  createdAt: string
  /** Plain text from the body's first paragraph; the whole body loads with the details. */
  excerpt: string
  comments: number
  workflow: 'none' | 'uncertain'
  /** False when the latest read didn't see it: its repository failed, or the read stopped short. */
  confirmed: boolean
}

export type AttentionItem = PullRequestItem | IssueItem

/** An issue's details, read when its row expands. */
export type IssueDetails = {
  /** The whole body as Markdown, made safe; nothing is cut short of GitHub's own limit. */
  body: string
  responses: AttentionResponse[]
  responsesPartial: boolean
}

/** How a tracked repository's issues are told apart from its workflow tasks. */
export type WorkflowEvidence =
  /**
   * The fields named for it hold its tasks: issues with any value in them are tasks. Issues with a
   * value in another field that holds the workflow's stages (`unmapped`) are uncertain.
   */
  | { kind: 'fields'; names: string[]; unmapped: string[] }
  /** It has no field a task workflow could use: its issues are ordinary. */
  | { kind: 'none' }
  /**
   * No field is named for it, but these hold the workflow's stages: issues with a value in them may
   * be tasks and are uncertain until a workspace project or Tasks names its workflow field.
   */
  | { kind: 'unmapped'; names: string[] }
  /** Its issues may be tasks: they are shown apart, with why. */
  | { kind: 'uncertain'; message: string }

/** A repository whose new issues the queue lists: one the account owns, or one it tracks besides. */
export type IncomingRepository = {
  /** `owner/repo`, on the account's host. */
  repository: string
  /** GitHub's id for it; null before a read that kept one. */
  id: string | null
  owned: boolean
  /** Tracked by the user's choice, owned or not. */
  tracked: boolean
  /** When its issues were last read; null before the first time. */
  readAt: string | null
  /** Its first read: issues opened since are new. */
  baselineAt: string | null
  /** Null before a read with issues; a confirmed zero needs none. */
  evidence: WorkflowEvidence | null
  /** Open issues in the window beyond those read. */
  partial: boolean
  /** Why its latest read failed, in the app's words; what was read before stays, unconfirmed. */
  problem: string | null
  /** Archived, or with issues off: not read for incoming issues, though tracked. */
  excluded: 'archived' | 'issues-off' | null
}

/** A repository the account owns, as discovery listed it. */
export type OwnedRepository = {
  /** `owner/repo`. */
  repository: string
  /** GitHub's id for it; null when discovered before ids were kept. */
  id: string | null
  fork: boolean
  archived: boolean
  issuesEnabled: boolean
  openIssues: number
}

/** What the account's incoming issues were read from, and how that went. */
export type IncomingOverview = {
  syncedAt: string | null
  problem: AttentionProblem | null
  owned: OwnedRepository[]
  /** How many repositories the account owns; more than `owned.length` when discovery stopped short. */
  ownedTotal: number
  /** Tracking stopped by the user, on this machine: nothing of these is read, owned or not. */
  stopped: string[]
  repositories: IncomingRepository[]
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

/**
 * Something Attention leaves out on this machine, whatever activity it has: GitHub's id for it,
 * and the name it was last verified under (`owner/repo#number` or `owner/repo`).
 */
export type VisibilityRule = { id: string; name: string }

export type AttentionVisibility =
  | { status: 'ready'; ignored: VisibilityRule[]; hidden: VisibilityRule[] }
  /** The saved rules couldn't be read: nothing is left out, none can change, nothing is briefed. */
  | { status: 'unreadable' }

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
  incoming: IncomingOverview
  /** Set-aside items, by key. */
  triage: Record<string, AttentionTriage>
  /** What the account's Attention leaves out: ignored items and hidden repositories. */
  visibility: AttentionVisibility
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
  /**
   * gh isn't signed in to that account now, the pull request left its queue, or this machine's
   * saved GitHub or Tasks files can't be read: nothing was set aside.
   */
  | { status: 'unavailable' }

/**
 * Leaves an item or a repository out of Attention for the account, or brings it back, on this
 * machine only. `id` is GitHub's id as the window was shown it, under `key` or `repository`.
 */
export type VisibilityRequest = { account: GitHubAccount } & (
  | { change: 'ignore'; key: string; id: string }
  | { change: 'hide'; repository: string; id: string }
  | { change: 'restore'; id: string }
  | { change: 'show'; id: string }
)

export type VisibilityResult =
  | { status: 'done'; visibility: AttentionVisibility }
  /** What main read now isn't what the window showed under that name: nothing changed. */
  | { status: 'changed' }
  | { status: 'invalid'; message: string }
  /** gh doesn't confirm that account now: nothing changed. */
  | { status: 'unavailable' }

/**
 * Track a typed repository, Stop tracking one read now, or Restore one stopped: on this machine
 * only. Nothing is asked of GitHub, and Tasks' projects never change.
 */
export type TrackingRequest = {
  account: GitHubAccount
  /** `owner/repo` on the account's host. */
  repository: string
  change: 'track' | 'stop' | 'restore'
}

export type TrackingResult =
  | { status: 'done' }
  /** Refused, in the app's words: nothing changed. */
  | { status: 'invalid'; message: string }
  /** gh doesn't confirm the account now: nothing changed. */
  | { status: 'unavailable' }

export type IssueDetailsResult =
  | { status: 'read'; details: IssueDetails }
  | { status: 'unavailable' }
  | { status: 'failed'; message: string }

/** Which of the account's own issues Created by me lists. */
export type AuthoredState = 'open' | 'closed'

/** An issue the account opened, anywhere it can see: listed on demand, kept in memory only. */
export type AuthoredIssue = {
  /** `host/owner/repo#number`. */
  key: string
  /** GitHub's id for it; null when GitHub's answer had none fit to keep. */
  id: string | null
  host: string
  /** `owner/repo`. */
  repository: string
  number: number
  title: string
  /** Built from the host, repository and number GitHub answered with, not taken from the answer. */
  url: string
  state: AuthoredState
  updatedAt: string
  /** Plain text from the body's first paragraph; the whole body loads with the details. */
  excerpt: string
  comments: number
  /**
   * `task` when its repository's workflow field holds a stage for it, `uncertain` when that can't be
   * told (as Incoming's May be tasks), `none` for an ordinary issue.
   */
  workflow: 'none' | 'uncertain' | 'task'
}

/** The latest listing of the account's own issues, as far as it was read. */
export type AuthoredListing = {
  /** Names this listing: only its latest one is continued. */
  listing: number
  state: AuthoredState
  /** Most recently updated first. */
  items: AuthoredIssue[]
  /** How many GitHub's search counts, read or not. */
  total: number
  /** More can be read: Load more continues it. */
  more: boolean
  /** This app's limits stop the listing while GitHub has more: the rest are only on GitHub. */
  capped: boolean
  /**
   * Something was left out or can't be told (skipped results, a cursor given again, a count that
   * doesn't add up): the list may miss issues, and an empty one isn't a confirmed zero.
   */
  incomplete: boolean
  /** Results left out: pull requests, ones GitHub wouldn't show here, repeats, unknown forms. */
  skipped: number
  readAt: string
}

/** Rows Created by me reads at most, per account and state. */
export const AUTHORED_LIMIT = 200

/** Pages Created by me reads at most per listing, whatever they hold: Load more always ends. */
export const AUTHORED_MAX_PAGES = 8

/** GitHub's search answers at most this many results, whatever it counts. */
export const SEARCH_CAP = 1000

type AuthoredRequest = {
  account: GitHubAccount
  state: AuthoredState
  /** The listing to continue, or null to list from the start. */
  more: number | null
}

export type AuthoredResult =
  | { status: 'read'; listing: AuthoredListing }
  /** gh isn't signed in to that account now: nothing of it is kept. */
  | { status: 'unavailable' }
  /** A later listing replaced the one asked to continue, or the request was overtaken. */
  | { status: 'stale' }
  | { status: 'failed'; message: string }

export const GITHUB_ATTENTION_CHANNELS = {
  read: 'github-attention:read',
  refresh: 'github-attention:refresh',
  triage: 'github-attention:triage',
  tracking: 'github-attention:tracking',
  issueDetails: 'github-attention:issue-details',
  authoredIssues: 'github-attention:authored-issues',
  forgetAuthored: 'github-attention:forget-authored',
  visibility: 'github-attention:visibility'
} as const

export type GitHubAttentionApi = {
  /** The signed-in accounts and what was read for them last time; reads nothing from GitHub. */
  readAttention: () => Promise<AttentionView>
  /** Reads every account's open pull requests from GitHub again; one refresh per account at a time. */
  refreshAttention: () => Promise<AttentionView>
  /** Sets an item aside or brings it back, on this machine only; returns the account's triage. */
  triageAttention: (request: TriageRequest) => Promise<TriageResult>
  /** Tracks a repository for the account, stops or restores it; on this machine only. */
  changeTracking: (request: TrackingRequest) => Promise<TrackingResult>
  /** Ignores an item or hides a repository from Attention, or brings it back; on this machine only. */
  changeVisibility: (request: VisibilityRequest) => Promise<VisibilityResult>
  /**
   * Lists the account's own issues, or continues its latest listing; read from GitHub each time
   * and kept in main's memory only, never with the queue.
   */
  readAuthoredIssues: (request: AuthoredRequest) => Promise<AuthoredResult>
  /** Forgets every listing of the user's own issues: Created by me closed. */
  forgetAuthoredIssues: () => Promise<void>
  /** Reads one listed issue's whole body and latest comments: incoming, or of the latest own listing. */
  readIssueDetails: (request: {
    account: GitHubAccount
    key: string
  }) => Promise<IssueDetailsResult>
}
