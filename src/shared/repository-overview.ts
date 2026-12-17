import {
  inWorkspace,
  type QueueScope,
  type RepositoryCounts,
  repositoryIdentity,
  staleRead
} from './github-attention'
import { issuesState, stoppedIn } from './tracked-repositories'
import type {
  AttentionSource,
  AttentionView,
  ChecksVerdict,
  GitHubAccount,
  PullRequestItem
} from './github-attention-api'
import {
  HEALTH_READ_LIMIT,
  type HealthEntry,
  type LatestRelease,
  RECENT_RELEASE_DAYS,
  type RepositoryHealthSource,
  type RepositoryHealthView
} from './repository-health-api'

/** What a row's verdict is: HEAD's checks, the user's pull requests' checks, or why there is none. */
export type RowVerdict = ChecksVerdict | 'unread' | 'archived'

/**
 * A repository of the overview: one the account owns or tracks (judged on its default branch), or
 * one it only contributes to (judged on the account's own pull requests there). One row each.
 */
export type OverviewRow = {
  /** `host/owner/repo`, as GitHub names it. */
  key: string
  account: GitHubAccount
  /** `owner/repo`. */
  repository: string
  role: 'owned' | 'tracked' | 'contribution'
  /** Null when not known: an owned repository kept from before discovery stopped short of it. */
  fork: boolean | null
  archived: boolean
  /** Null when nothing read says. */
  issuesEnabled: boolean | null
  /** Its default branch as last read; null for contributions and archived repositories. */
  entry: HealthEntry | null
  /** The account's open pull requests in it, whatever its role. */
  pullRequests: PullRequestItem[]
  verdict: RowVerdict
  /**
   * The verdict stands on a recent read that worked: for a default branch, its own read (not one
   * kept after a failure or past the limit, nor older than 5 minutes); for pull requests, the
   * account's latest read, recent, and with every pull request read unless one read fails.
   * Unconfirmed verdicts show, marked, but aren't counted.
   */
  confirmed: boolean
  /** When what the verdict is about last changed: HEAD's commit, or the pull requests' activity. */
  changedAt: string | null
}

const RANK: Record<RowVerdict, number> = {
  failing: 0,
  unknown: 1,
  cancelled: 2,
  running: 3,
  unread: 4,
  none: 5,
  skipped: 6,
  passing: 7,
  archived: 8
}

const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

const healthOf = (
  health: readonly RepositoryHealthSource[],
  account: GitHubAccount
): RepositoryHealthSource | undefined =>
  health.find((each) => accountKey(each.account) === accountKey(account))

/**
 * The GitHub view's queue without what gh no longer confirms, by what a read of the default
 * branches just found: an account signed out of, a host gone, or another account signed in to.
 * Null when it has nothing to drop, or when that read failed and so confirms nothing either way.
 */
export function confirmedView(
  view: AttentionView,
  health: RepositoryHealthView
): AttentionView | null {
  if (health.status === 'failed') return null
  if (health.status !== 'ready')
    return view.status === health.status ? null : { status: health.status }
  if (view.status !== 'ready') return null
  const sources = view.sources.filter(
    (source) => healthOf(health.sources, source.account) !== undefined
  )
  return sources.length === view.sources.length ? null : { ...view, sources }
}

/** How many of the account's open pull requests were read, of how many GitHub counted. */
export function pullRequestsRead(source: AttentionSource): { read: number; total: number } {
  const read = source.items.filter((item) => item.kind === 'pull-request').length
  return { read, total: Math.max(read, source.total) }
}

/**
 * The accounts the overview shows: those this opening's default-branch read confirms (gh signed in
 * now) that the pull requests were read for too. `unmatched`: confirmed accounts whose pull
 * requests aren't read, as when gh changed accounts since; nothing of them shows yet.
 */
export function overviewAccounts(
  sources: readonly AttentionSource[],
  health: readonly RepositoryHealthSource[]
): { shown: AttentionSource[]; unmatched: GitHubAccount[] } {
  return {
    shown: sources.filter((source) => healthOf(health, source.account) !== undefined),
    unmatched: health
      .map((each) => each.account)
      .filter(
        (account) => !sources.some((source) => accountKey(source.account) === accountKey(account))
      )
  }
}

/**
 * What the opening should read from GitHub to show what is current: the pull requests when an
 * account's are stale or not read, and the default branches (as `host/owner/repo` in lower case)
 * never read, or not for a while, among those a refresh reads.
 */
export function overviewReads(
  sources: readonly AttentionSource[],
  health: readonly RepositoryHealthSource[],
  now: number
): { pullRequests: boolean; branches: string[] } {
  const { shown, unmatched } = overviewAccounts(sources, health)
  return {
    pullRequests: unmatched.length > 0 || shown.some((source) => staleRead(source.syncedAt, now)),
    branches: health.flatMap((source) =>
      source.entries
        .slice(0, HEALTH_READ_LIMIT)
        .filter((entry) => staleRead(entry.readAt, now))
        .map((entry) => `${source.account.host}/${entry.repository}`.toLowerCase())
    )
  }
}

/** The most pressing verdict, unknown when there is none. */
const worst = (verdicts: readonly RowVerdict[]): RowVerdict =>
  verdicts.toSorted((a, b) => RANK[a] - RANK[b])[0] ?? 'unknown'

type Draft = Omit<OverviewRow, 'verdict' | 'confirmed' | 'changedAt'>

/**
 * Every repository of each account's overview: the ones it owns as discovery last listed them, the
 * ones it tracks besides, none it stopped, and those of its open pull requests; each once. Only accounts
 * {@link overviewAccounts} shows: none before the default-branch read answers, nor one gh no
 * longer confirms. Failures come first, archived repositories last.
 */
export function overviewRows(
  sources: readonly AttentionSource[],
  health: readonly RepositoryHealthSource[],
  now: number
): OverviewRow[] {
  return overviewAccounts(sources, health)
    .shown.flatMap((source) => {
      const { account } = source
      const read = healthOf(health, account)
      const entries = new Map(
        (read?.entries ?? []).map((entry) => [entry.repository.toLowerCase(), entry])
      )
      const rows = new Map<string, Draft>()
      const add = (repository: string, draft: Partial<Draft>): void => {
        const key = repository.toLowerCase()
        const known = rows.get(key)
        rows.set(key, {
          key: `${account.host}/${repository}`,
          account,
          repository,
          role: 'contribution',
          fork: false,
          archived: false,
          issuesEnabled: null,
          entry: null,
          pullRequests: [],
          ...known,
          ...draft
        })
      }
      for (const owned of source.incoming.owned) {
        // Stopped: none of its own rows; the account's pull requests there still make one below.
        if (stoppedIn(source.incoming, owned.repository)) continue
        add(owned.repository, {
          role: 'owned',
          fork: owned.fork,
          archived: owned.archived,
          issuesEnabled: owned.issuesEnabled
        })
      }
      // Owned, kept from before a discovery stopping short: still the account's, though whether a
      // fork isn't known.
      for (const kept of source.incoming.repositories) {
        if (!kept.owned || rows.has(kept.repository.toLowerCase())) continue
        if (stoppedIn(source.incoming, kept.repository)) continue
        const issues = issuesState(source.incoming, kept.repository)
        add(kept.repository, {
          role: 'owned',
          fork: null,
          archived: issues === 'archived',
          issuesEnabled: issues === 'on' ? true : issues === 'off' ? false : null
        })
      }
      for (const tracked of source.incoming.repositories) {
        if (!tracked.tracked) continue
        const known = rows.get(tracked.repository.toLowerCase())
        add(known?.repository ?? tracked.repository, {
          role: known?.role ?? 'tracked',
          archived: (known?.archived ?? false) || tracked.excluded === 'archived',
          issuesEnabled: tracked.excluded === 'issues-off' ? false : (known?.issuesEnabled ?? null)
        })
      }
      for (const item of source.items) {
        if (item.kind !== 'pull-request') continue
        const known = rows.get(item.repository.toLowerCase())
        add(known?.repository ?? item.repository, {
          pullRequests: [...(known?.pullRequests ?? []), item]
        })
      }
      const pullRequestsStale = source.problem !== null || staleRead(source.syncedAt, now)
      const { read: readCount, total } = pullRequestsRead(source)
      return [...rows.values()].map((draft): OverviewRow => {
        if (draft.role === 'contribution') {
          const verdict = worst(draft.pullRequests.map((each) => each.checks.verdict))
          return {
            ...draft,
            verdict,
            // Pull requests not read may be anywhere: only a failure read stands without them.
            confirmed: !pullRequestsStale && (readCount >= total || verdict === 'failing'),
            changedAt:
              draft.pullRequests
                .map((each) => each.activityAt)
                .toSorted()
                .at(-1) ?? null
          }
        }
        const entry = entries.get(draft.repository.toLowerCase()) ?? null
        const known = entry?.health ?? null
        // What GitHub said last wins over discovery's older list.
        const archived = draft.archived || known?.archived === true
        const row = {
          ...draft,
          archived,
          issuesEnabled: known?.issuesEnabled ?? draft.issuesEnabled,
          entry: archived ? null : entry
        }
        if (archived) return { ...row, verdict: 'archived', confirmed: true, changedAt: null }
        if (known === null) return { ...row, verdict: 'unread', confirmed: false, changedAt: null }
        return {
          ...row,
          verdict: known.branch?.checks.state ?? 'none',
          confirmed: entry?.problem === null && !staleRead(entry.readAt, now),
          changedAt: known.branch?.committedAt ?? null
        }
      })
    })
    .toSorted(
      (a, b) =>
        RANK[a.verdict] - RANK[b.verdict] ||
        a.repository.localeCompare(b.repository) ||
        a.key.localeCompare(b.key)
    )
}

/** Whether a row is in the scope the GitHub view shows. */
export function inOverviewScope(
  row: OverviewRow,
  scope: QueueScope,
  workspaceRepositories: readonly string[]
): boolean {
  if (scope.kind === 'all') return true
  if (scope.kind === 'workspace') return inWorkspace(row.key, workspaceRepositories)
  return inWorkspace(row.key, [scope.repository])
}

const failing = (row: OverviewRow): boolean => row.confirmed && row.verdict === 'failing'

/** Rows whose default branch or pull requests fail, by the latest read: what the view counts. */
export const failingRows = (rows: readonly OverviewRow[]): OverviewRow[] => rows.filter(failing)

/**
 * Each row's repository by {@link repositoryIdentity}, counted 1 when {@link failingRows} has it:
 * once however many of its jobs, pull requests or accounts fail, and named as its first row is.
 */
export function failingByRepository(rows: readonly OverviewRow[]): RepositoryCounts {
  const counts: RepositoryCounts = new Map()
  for (const row of rows) {
    const identity = repositoryIdentity(row.key)
    const known = counts.get(identity)
    const count = failing(row) ? 1 : 0
    if (known === undefined) counts.set(identity, { repository: row.key, count })
    else known.count = Math.max(known.count, count)
  }
  return counts
}

/** A release with its row; `confirmed` when its read is the row's own, recent, that worked. */
export type RecentRelease = { row: OverviewRow; release: LatestRelease; confirmed: boolean }

/**
 * The latest release of each owned or tracked row, when published in the last
 * {@link RECENT_RELEASE_DAYS} days: newest first. Not a feed: one release a repository at most.
 */
export function recentReleases(rows: readonly OverviewRow[], now: number): RecentRelease[] {
  const since = now - RECENT_RELEASE_DAYS * 24 * 60 * 60_000
  return rows
    .flatMap((row): RecentRelease[] => {
      const release = row.entry?.health?.release ?? null
      return release !== null && Date.parse(release.publishedAt) >= since
        ? [{ row, release, confirmed: row.confirmed }]
        : []
    })
    .toSorted((a, b) => b.release.publishedAt.localeCompare(a.release.publishedAt))
}
