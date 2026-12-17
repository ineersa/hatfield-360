import { staleRead } from './github-attention'
import type { AttentionSource, GitHubAccount } from './github-attention-api'
import type { RepositoryHealthSource } from './repository-health-api'
import { type OverviewRow, pullRequestsRead } from './repository-overview'

/** Which verdicts the Repositories table shows; never a GitHub read. */
export type HealthFilter = 'any' | 'failing' | 'running' | 'passing' | 'no-checks' | 'unconfirmed'

/** Which kind of repository the table shows. */
export type RoleFilter = 'any' | 'owned' | 'other-tracked' | 'contribution' | 'fork'

/**
 * `failures`: the overview's own order, most pressing verdict first. `updated`: most recent
 * activity first, as {@link OverviewRow.changedAt} defines it (HEAD's commit for owned and tracked
 * repositories, the latest activity of the user's pull requests for contributions); rows with
 * none last. `name`: by owner/repo. Ties always fall back to owner/repo, then host.
 */
export type RepositorySort = 'failures' | 'updated' | 'name'

/** The Repositories table's local view of the rows in scope; it changes nothing tracked. */
export type RepositoryBrowse = {
  /** Private input: kept only while Repositories shows, for the same accounts. */
  query: string
  health: HealthFilter
  role: RoleFilter
  hideNoChecks: boolean
  sort: RepositorySort
}

export const BROWSE_DEFAULTS: RepositoryBrowse = {
  query: '',
  health: 'any',
  role: 'any',
  hideNoChecks: false,
  sort: 'failures'
}

/** Whether anything narrows the table, so Clear has something to clear. */
export const browseNarrowed = (browse: RepositoryBrowse): boolean =>
  browse.query.trim() !== '' ||
  browse.health !== 'any' ||
  browse.role !== 'any' ||
  browse.hideNoChecks

/**
 * A change to the table's view, without contradictions: showing only No checks and hiding them
 * aren't both on.
 */
export function changeBrowse(
  browse: RepositoryBrowse,
  change: Partial<RepositoryBrowse>
): RepositoryBrowse {
  const next = { ...browse, ...change }
  if (change.health === 'no-checks') return { ...next, hideNoChecks: false }
  if (change.hideNoChecks === true && next.health === 'no-checks') return { ...next, health: 'any' }
  return next
}

/**
 * Owner/repo, or a fragment of it, ignoring case. A host names itself only when typed first and
 * followed by a slash (owners never hold a dot): `github.com/acme/` is acme's repositories there.
 */
export function matchesQuery(row: OverviewRow, query: string): boolean {
  const text = query.trim().toLowerCase()
  if (text === '') return true
  const slash = text.indexOf('/')
  const host = slash < 0 ? '' : text.slice(0, slash)
  if (host.includes('.'))
    return (
      row.account.host.toLowerCase() === host &&
      row.repository.toLowerCase().startsWith(text.slice(slash + 1))
    )
  return row.repository.toLowerCase().includes(text)
}

/**
 * A verdict filter shows only verdicts a recent, complete read confirms, as the side panel counts
 * failures: an earlier pass kept after a failed or old read is Not confirmed, never Passing.
 */
const HEALTH: Record<HealthFilter, (row: OverviewRow) => boolean> = {
  any: () => true,
  failing: (row) => row.confirmed && row.verdict === 'failing',
  running: (row) => row.confirmed && row.verdict === 'running',
  passing: (row) => row.confirmed && row.verdict === 'passing',
  'no-checks': (row) => row.confirmed && row.verdict === 'none',
  // A verdict GitHub's checks don't settle, or one whose read isn't recent or complete.
  unconfirmed: (row) => row.verdict === 'unknown' || (!row.confirmed && row.verdict !== 'archived')
}

const roleMatches = (row: OverviewRow, role: RoleFilter): boolean =>
  role === 'any'
    ? true
    : role === 'fork'
      ? // Only one known to be: whether one kept from before is a fork isn't known.
        row.fork === true
      : role === 'other-tracked'
        ? row.role === 'tracked'
        : row.role === role

const byName = (a: OverviewRow, b: OverviewRow): number =>
  a.repository.toLowerCase().localeCompare(b.repository.toLowerCase()) ||
  a.repository.localeCompare(b.repository) ||
  a.key.localeCompare(b.key)

/**
 * The rows the table shows, in its order. `rows` are the scope's, in the overview's order
 * (failures first), which `failures` keeps; the other orders are stable on ties.
 */
export function browseRows(rows: readonly OverviewRow[], browse: RepositoryBrowse): OverviewRow[] {
  const shown = rows.filter(
    (row) =>
      matchesQuery(row, browse.query) &&
      HEALTH[browse.health](row) &&
      roleMatches(row, browse.role) &&
      // Only a confirmed No checks hides: a read not current may have found checks.
      !(browse.hideNoChecks && row.confirmed && row.verdict === 'none')
  )
  if (browse.sort === 'name') return shown.toSorted(byName)
  if (browse.sort === 'updated')
    return shown.toSorted((a, b) => {
      if (a.changedAt === b.changedAt) return byName(a, b)
      if (a.changedAt === null) return 1
      if (b.changedAt === null) return -1
      return Date.parse(b.changedAt) - Date.parse(a.changedAt) || byName(a, b)
    })
  return shown
}

const HOST =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/**
 * The repository's page on its account's host, or null when the names read aren't plain: only
 * a host name and an owner/repo, never a path, query or another scheme.
 */
export function repositoryUrl(row: Pick<OverviewRow, 'account' | 'repository'>): string | null {
  const { host } = row.account
  const [owner, name] = row.repository.split('/')
  if (
    !HOST.test(host) ||
    !REPOSITORY.test(row.repository) ||
    [owner, name].some((part) => part === '.' || part === '..')
  )
    return null
  return `https://${host.toLowerCase()}/${row.repository}`
}

/** The row a detail page was opened for, when it is still among the scope's rows read now. */
export const rowOf = (rows: readonly OverviewRow[], key: string | null): OverviewRow | null =>
  key === null ? null : (rows.find((row) => row.key.toLowerCase() === key.toLowerCase()) ?? null)

/**
 * Why the rows read may not be every repository, or not current: per account, what wasn't
 * listed or read, or whose latest read failed. Only counts and the app's own words, never
 * anything GitHub said.
 */
export type CoverageGap = { account: GitHubAccount } & (
  | { kind: 'account-not-read' }
  | { kind: 'listing-not-read' }
  | { kind: 'listing-failed' }
  | { kind: 'owned-capped'; listed: number; total: number }
  | { kind: 'pull-requests-not-read' }
  | { kind: 'pull-requests-failed' }
  /** `failuresConfirmed`: the read is recent, so a failing pull request read still counts. */
  | { kind: 'pull-requests-partial'; read: number; total: number; failuresConfirmed: boolean }
  | { kind: 'branches-failed'; problem: NonNullable<RepositoryHealthSource['problem']> }
  | { kind: 'branches-not-read'; count: number }
  | { kind: 'repositories-failed'; count: number }
)

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

/**
 * The gaps of what the overview shows: `sources` are the accounts it shows, `unmatched` those
 * gh confirms whose pull requests aren't read yet, `health` the default branches' read.
 */
export function coverageGaps(
  sources: readonly AttentionSource[],
  unmatched: readonly GitHubAccount[],
  health: readonly RepositoryHealthSource[],
  now: number
): CoverageGap[] {
  return [
    ...unmatched.map((account): CoverageGap => ({ account, kind: 'account-not-read' })),
    ...sources.flatMap((source): CoverageGap[] => {
      const { account, incoming } = source
      const { read, total } = pullRequestsRead(source)
      const branches = health.find((each) => sameAccount(each.account, account))
      const failedEntries = branches?.entries.filter((entry) => entry.problem !== null).length ?? 0
      const gaps: (CoverageGap | null)[] = [
        incoming.syncedAt === null ? { account, kind: 'listing-not-read' } : null,
        incoming.problem === null ? null : { account, kind: 'listing-failed' },
        incoming.ownedTotal > incoming.owned.length
          ? {
              account,
              kind: 'owned-capped',
              listed: incoming.owned.length,
              total: incoming.ownedTotal
            }
          : null,
        source.syncedAt === null ? { account, kind: 'pull-requests-not-read' } : null,
        source.problem === null ? null : { account, kind: 'pull-requests-failed' },
        // A failed read confirms no contribution: its own note says so, not a partial one.
        source.problem === null && source.syncedAt !== null && read < total
          ? {
              account,
              kind: 'pull-requests-partial',
              read,
              total,
              failuresConfirmed: !staleRead(source.syncedAt, now)
            }
          : null,
        branches === undefined || branches.problem === null
          ? null
          : { account, kind: 'branches-failed', problem: branches.problem },
        (branches?.unread ?? 0) > 0
          ? { account, kind: 'branches-not-read', count: branches?.unread ?? 0 }
          : null,
        failedEntries > 0 ? { account, kind: 'repositories-failed', count: failedEntries } : null
      ]
      return gaps.filter((gap) => gap !== null)
    })
  ]
}
