import type { OverviewRow } from './repository-overview'

/** Which verdicts the Repositories table shows; never a GitHub read. */
export type HealthFilter = 'any' | 'failing' | 'running' | 'passing' | 'no-checks' | 'unconfirmed'

/** Which kind of repository the table shows. */
export type RoleFilter = 'any' | 'owned' | 'pinned' | 'contribution' | 'fork'

/**
 * `failures`: the overview's own order, most pressing verdict first. `updated`: most recent
 * activity first, as {@link OverviewRow.changedAt} defines it (HEAD's commit for owned and pinned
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

/** Owner/repo, or a fragment of it, ignoring case; the host too when typed. */
export function matchesQuery(row: OverviewRow, query: string): boolean {
  const text = query.trim().toLowerCase()
  return text === '' || row.key.toLowerCase().includes(text)
}

/** Verdicts read from no checks, or no read at all, are never passing. */
const HEALTH: Record<HealthFilter, (row: OverviewRow) => boolean> = {
  any: () => true,
  failing: (row) => row.verdict === 'failing',
  running: (row) => row.verdict === 'running',
  passing: (row) => row.verdict === 'passing',
  'no-checks': (row) => row.verdict === 'none',
  // A verdict GitHub's checks don't settle, or one whose read isn't recent or complete.
  unconfirmed: (row) => row.verdict === 'unknown' || (!row.confirmed && row.verdict !== 'archived')
}

const roleMatches = (row: OverviewRow, role: RoleFilter): boolean =>
  role === 'any' ? true : role === 'fork' ? row.fork : row.role === role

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
      !(browse.hideNoChecks && row.verdict === 'none')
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
