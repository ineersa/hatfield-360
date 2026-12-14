import { inWorkspace, type QueueScope, staleRead } from './github-attention'
import type {
  AttentionChecks,
  AttentionSource,
  GitHubAccount,
  PullRequestItem
} from './github-attention-api'
import {
  type HealthEntry,
  type HeadChecksState,
  type LatestRelease,
  RECENT_RELEASE_DAYS,
  type RepositoryHealthSource
} from './repository-health-api'

/** What a row's verdict is: HEAD's checks, the user's pull requests' checks, or why there is none. */
export type RowVerdict = HeadChecksState | 'unread' | 'archived'

/**
 * A repository of the overview: one the account owns or pins (judged on its default branch), or
 * one it only contributes to (judged on the account's own pull requests there). One row each.
 */
export type OverviewRow = {
  /** `host/owner/repo`, as GitHub names it. */
  key: string
  account: GitHubAccount
  /** `owner/repo`. */
  repository: string
  role: 'owned' | 'pinned' | 'contribution'
  fork: boolean
  archived: boolean
  /** Null when nothing read says. */
  issuesEnabled: boolean | null
  /** Its default branch as last read; null for contributions and archived repositories. */
  entry: HealthEntry | null
  /** The account's open pull requests in it, whatever its role. */
  pullRequests: PullRequestItem[]
  verdict: RowVerdict
  /**
   * The verdict stands on the latest read: not an earlier one kept after a failure, nor one older
   * than the views read again after. Unconfirmed verdicts show, marked, but aren't counted.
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

/**
 * A pull request's checks as a verdict: a failure only when a failing check is named, a
 * cancellation only when every check that didn't pass was read and cancelled, success only with a
 * check that passed; what else the rollup says is unknown.
 */
export function pullRequestVerdict(checks: AttentionChecks): HeadChecksState {
  if (checks.state === 'failing')
    return checks.failing.length > 0 ? 'failing' : checks.cancelled ? 'cancelled' : 'unknown'
  if (checks.state === 'passing')
    return checks.passed > 0 ? 'passing' : checks.partial ? 'unknown' : 'skipped'
  return checks.state
}

const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

/** The most pressing verdict, unknown when there is none. */
const worst = (verdicts: readonly RowVerdict[]): RowVerdict =>
  verdicts.toSorted((a, b) => RANK[a] - RANK[b])[0] ?? 'unknown'

type Draft = Omit<OverviewRow, 'verdict' | 'confirmed' | 'changedAt'>

/**
 * Every repository of each account's overview: the ones it owns as discovery last listed them, the
 * ones it pins, and those of its open pull requests; each once. Health shows only for an account
 * both reads are for. Failures come first, archived repositories last.
 */
export function overviewRows(
  sources: readonly AttentionSource[],
  health: readonly RepositoryHealthSource[],
  now: number
): OverviewRow[] {
  return sources
    .flatMap((source) => {
      const { account } = source
      const read = health.find((each) => accountKey(each.account) === accountKey(account))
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
      for (const owned of source.incoming.owned)
        add(owned.repository, {
          role: 'owned',
          fork: owned.fork,
          archived: owned.archived,
          issuesEnabled: owned.issuesEnabled
        })
      for (const tracked of source.incoming.repositories) {
        if (!tracked.pinned) continue
        const known = rows.get(tracked.repository.toLowerCase())
        add(known?.repository ?? tracked.repository, {
          role: known?.role ?? 'pinned',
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
      const healthStale =
        read === undefined || read.problem !== null || staleRead(read.syncedAt, now)
      const pullRequestsStale = source.problem !== null || staleRead(source.syncedAt, now)
      return [...rows.values()].map((draft): OverviewRow => {
        if (draft.role === 'contribution') {
          const verdict = worst(draft.pullRequests.map((each) => pullRequestVerdict(each.checks)))
          return {
            ...draft,
            verdict,
            confirmed: !pullRequestsStale,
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
          confirmed: !healthStale && entry?.problem === null,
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

/** Rows whose default branch or pull requests fail, by the latest read: what the view counts. */
export const failingRows = (rows: readonly OverviewRow[]): OverviewRow[] =>
  rows.filter((row) => row.confirmed && row.verdict === 'failing')

export type RecentRelease = { row: OverviewRow; release: LatestRelease }

/**
 * The latest release of each owned or pinned row, when published in the last
 * {@link RECENT_RELEASE_DAYS} days: newest first. Not a feed: one release a repository at most.
 */
export function recentReleases(rows: readonly OverviewRow[], now: number): RecentRelease[] {
  const since = now - RECENT_RELEASE_DAYS * 24 * 60 * 60_000
  return rows
    .flatMap((row): RecentRelease[] => {
      const release = row.entry?.health?.release ?? null
      return release !== null && Date.parse(release.publishedAt) >= since ? [{ row, release }] : []
    })
    .toSorted((a, b) => b.release.publishedAt.localeCompare(a.release.publishedAt))
}
