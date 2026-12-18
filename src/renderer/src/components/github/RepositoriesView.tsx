import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleHelp,
  CircleMinus,
  CircleSlash,
  CircleX,
  Archive,
  ExternalLink,
  RefreshCw,
  Search,
  Tag
} from 'lucide-react'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { useDependabotStore } from '@/state/dependabot-store'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import {
  type RepositorySection,
  useRepositoryHealth,
  useRepositoryHealthStore
} from '@/state/repository-health-store'
import { ActionsRunsSection } from './ActionsRunsSection'
import { ReleaseHistorySection } from './ReleaseHistorySection'
import { Choice } from './Choice'
import { COVERAGE, SEVERITY, useDependabotSources } from './DependabotSection'
import { Notice } from './Notice'
import {
  openLink,
  RepositoryActionsButton,
  RepositoryContextMenu,
  repositoryActions,
  showAlerts
} from './RepositoryActions'
import { keyKeptByControl, onRowListKeyDown } from './row-list-keys'
import { inWorkspace, staleRead } from '../../../../shared/github-attention'
import type { AttentionSource, PullRequestItem } from '../../../../shared/github-attention-api'
import {
  HEALTH_READ_LIMIT,
  type HeadCheck,
  RECENT_RELEASE_DAYS,
  type RepositoryHealthSource
} from '../../../../shared/repository-health-api'
import { dependabotGroups, type RepositoryGroup } from '../../../../shared/dependabot-groups'
import {
  browseNarrowed,
  type CoverageGap,
  coverageGaps,
  browseRows,
  type HealthFilter,
  matchesQuery,
  type RepositorySort,
  type RoleFilter,
  rowOf
} from '../../../../shared/repository-browser'
import {
  inOverviewScope,
  overviewAccounts,
  type OverviewRow,
  overviewRows,
  pullRequestsRead,
  recentReleases,
  type RowVerdict
} from '../../../../shared/repository-overview'

const VERDICTS: Record<RowVerdict, { label: string; Icon: typeof CircleCheck; tone: string }> = {
  failing: { label: 'Failing', Icon: CircleX, tone: 'text-error' },
  unknown: { label: 'Not confirmed', Icon: CircleHelp, tone: 'text-warning' },
  cancelled: { label: 'Cancelled', Icon: CircleSlash, tone: 'text-muted-foreground' },
  running: { label: 'Running', Icon: CircleDot, tone: 'text-link' },
  unread: { label: 'Not read yet', Icon: CircleDashed, tone: 'text-muted-foreground' },
  none: { label: 'No checks', Icon: CircleMinus, tone: 'text-muted-foreground' },
  skipped: { label: 'Only skipped', Icon: CircleMinus, tone: 'text-muted-foreground' },
  passing: { label: 'Passing', Icon: CircleCheck, tone: 'text-success' },
  archived: { label: 'Archived', Icon: Archive, tone: 'text-muted-foreground' }
}

const CHECK_KIND: Record<HeadCheck['kind'], string> = {
  actions: 'Actions run',
  check: 'Check',
  status: 'Status'
}

const CHECK_STATE: Record<HeadCheck['state'], string> = {
  failed: 'failed',
  cancelled: 'cancelled',
  unknown: 'ended in a state this app doesn’t know',
  running: 'running'
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

function LinkButton({ url, children }: { url: string; children: string }): React.JSX.Element {
  return (
    <Button size="xs" variant="ghost" onClick={() => openLink(url)}>
      {children}
      <ExternalLink aria-hidden />
    </Button>
  )
}

/** What the verdict is about, so a pull request's checks never pass for the default branch's. */
function targetLine(row: OverviewRow): string {
  if (row.role === 'contribution') {
    const [only] = row.pullRequests
    return row.pullRequests.length === 1 && only !== undefined
      ? `Your PR #${only.number}`
      : `${plural(row.pullRequests.length, 'PR')} of yours`
  }
  if (row.archived) return 'Not read'
  const branch = row.entry?.health?.branch ?? null
  if (row.entry?.health === null || row.entry === null) return 'Default branch'
  if (branch === null) return 'No default branch'
  return `${branch.name} · ${branch.oid.slice(0, 7)}`
}

function workLine(row: OverviewRow): string {
  const yours = row.pullRequests.length
  const failing = row.pullRequests.filter((each) => each.checks.verdict === 'failing').length
  if (row.role === 'contribution')
    return `${plural(yours, 'PR')} of yours${failing > 0 ? ` · ${failing} failing` : ''}`
  const health = row.entry?.health ?? null
  const parts = [
    health === null ? null : plural(health.openPullRequests, 'open PR'),
    row.issuesEnabled === false
      ? 'issues off'
      : health === null
        ? null
        : plural(health.openIssues, 'open issue'),
    yours > 0 ? `${yours} yours` : null
  ]
  return parts.filter((part) => part !== null).join(' · ') || '—'
}

function Verdict({ row }: { row: OverviewRow }): React.JSX.Element {
  const { Icon, tone, label } = VERDICTS[row.verdict]
  return (
    <span
      className={cn('flex items-center gap-1.5', row.confirmed ? tone : 'text-muted-foreground')}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      {label}
      {row.confirmed || row.verdict === 'unread' ? null : (
        <span className="type-hint">(not confirmed)</span>
      )}
    </span>
  )
}

function PullRequestLines({
  pullRequests,
  now
}: {
  pullRequests: readonly PullRequestItem[]
  now: number
}): React.JSX.Element {
  return (
    <ul className="flex flex-col gap-1">
      {pullRequests.map((each) => {
        const verdict = VERDICTS[each.checks.verdict]
        return (
          <li key={each.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-48 flex-1 truncate">
              #{each.number} {each.title}
            </span>
            <span className={cn('type-hint', verdict.tone)}>
              Its checks: {verdict.label.toLowerCase()}
              {each.checks.partial ? ' (more than were read)' : ''}
            </span>
            <span className="type-hint">{agoText(Date.parse(each.activityAt), now)}</span>
            <LinkButton url={`${each.url}/checks`}>Checks</LinkButton>
            <LinkButton url={each.url}>Open PR</LinkButton>
          </li>
        )
      })}
    </ul>
  )
}

/** What a row's verdict rests on: HEAD's checks that didn't pass, the user's pull requests, why not read. */
function RowDetails({
  row,
  now,
  pullRequestsMissing
}: {
  row: OverviewRow
  now: number
  /** Open pull requests of the account not read: some may be in this repository. */
  pullRequestsMissing: number
}): React.JSX.Element {
  const health = row.entry?.health ?? null
  const branch = health?.branch ?? null
  return (
    <div className="flex flex-col gap-3 border-t border-separator px-3 py-2">
      {row.role === 'contribution' && !row.confirmed ? (
        <p className="type-description text-warning">
          {pullRequestsMissing > 0
            ? `${plural(pullRequestsMissing, 'open pull request')} of yours weren’t read: any here aren’t shown, so this isn’t confirmed.`
            : 'Your pull requests weren’t read in the last 5 minutes, or the latest read failed: this isn’t confirmed.'}
        </p>
      ) : null}
      {row.entry?.problem ? (
        <p className="type-description text-warning">
          {row.entry.problem}
          {health === null || row.entry.readAt === null
            ? ''
            : ` Shown is the read from ${agoText(Date.parse(row.entry.readAt), now)}.`}
        </p>
      ) : row.role !== 'contribution' && !row.archived && !row.confirmed && health !== null ? (
        <p className="type-description text-warning">
          Read {agoText(Date.parse(row.entry?.readAt ?? ''), now)}, not in the last 5 minutes: this
          isn’t confirmed.
        </p>
      ) : null}
      {row.archived ? (
        <p className="type-description">Archived: its default branch isn’t judged.</p>
      ) : null}
      {branch !== null ? (
        <section aria-label="Default branch" className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h4 className="type-group-label min-w-0 flex-1">
              Default branch {branch.name}, HEAD {branch.oid.slice(0, 7)} ·{' '}
              {agoText(Date.parse(branch.committedAt), now)}
            </h4>
            <LinkButton url={branch.url}>Open commit</LinkButton>
          </div>
          <p className="type-description">
            {branch.checks.state === 'none'
              ? 'No checks are reported on HEAD. That isn’t a pass: Actions may be off, or have nothing that runs on this branch.'
              : branch.checks.state === 'unknown'
                ? 'GitHub’s rollup doesn’t match the checks read: it may fail or pass on checks past those read.'
                : branch.checks.state === 'skipped'
                  ? 'Every check on HEAD was skipped or neutral: nothing passed.'
                  : `${plural(branch.checks.total, 'check')} on HEAD, ${branch.checks.passed} passed among those read.`}
            {branch.checks.partial ? ` Only the first 50 were read.` : ''}
          </p>
          {branch.checks.problems.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {branch.checks.problems.map((check, index) => (
                <li
                  key={`${check.kind} ${check.name} ${index}`}
                  className="flex flex-wrap items-center gap-x-3"
                >
                  <span className="min-w-48 flex-1 truncate">
                    <span className="type-hint">{CHECK_KIND[check.kind]}</span> {check.name}{' '}
                    {CHECK_STATE[check.state]}
                  </span>
                  <LinkButton url={check.url}>
                    {check.kind === 'actions' ? 'Open run' : 'Open commit'}
                  </LinkButton>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : health !== null && !row.archived ? (
        <p className="type-description">It has no default branch yet: nothing to judge.</p>
      ) : null}
      {row.pullRequests.length > 0 ? (
        <section aria-label="Your pull requests" className="flex flex-col gap-1">
          <h4 className="type-group-label">
            Your pull requests
            {row.role === 'contribution' ? '' : ': their checks, not the default branch’s'}
          </h4>
          <PullRequestLines pullRequests={row.pullRequests} now={now} />
        </section>
      ) : null}
      {health?.release ? (
        <p className="type-description flex flex-wrap items-center gap-x-3">
          <span className="min-w-0 flex-1">
            Latest stable release {health.release.tag} ·{' '}
            {agoText(Date.parse(health.release.publishedAt), now)}
          </span>
          {health.release.url === null ? null : (
            <LinkButton url={health.release.url}>Open release</LinkButton>
          )}
        </p>
      ) : null}
    </div>
  )
}

const hint = (text: string): React.JSX.Element => (
  <span className="type-hint px-3 py-2 @2xl:px-0">{text}</span>
)

/**
 * The row's Dependabot alerts, from the same read as Attention's: packages by their most severe
 * alert, or why there is nothing to count. The checks verdict is never changed by it.
 */
function SecurityCell({
  row,
  group
}: {
  row: OverviewRow
  group: RepositoryGroup | undefined
}): React.JSX.Element {
  // As Attention's section judges it: a read or refresh of this opening and accounts runs.
  const reading = useDependabotStore((state) => state.refreshing || state.asking)
  if (row.role === 'contribution') return hint('Not tracked')
  if (row.archived) return hint('Not read: archived')
  // Not read yet while a read runs is being read now: an earlier read isn't its answer.
  if (group === undefined || group.coverage === 'unread')
    return hint(reading ? 'Reading…' : COVERAGE.unread)
  const [top] = group.packages
  if (top === undefined)
    return hint(
      group.coverage === 'checked'
        ? `No open alerts${group.snoozedPackages.length > 0 ? ' shown; some snoozed' : ''}`
        : COVERAGE[group.coverage]
    )
  const count = group.packages.filter((each) => each.severity === top.severity).length
  return (
    <Button
      size="xs"
      variant="ghost"
      className="h-auto flex-col items-start gap-0 self-start py-1"
      aria-label={`Security of ${row.repository}: ${count} ${top.severity} ${count === 1 ? 'package' : 'packages'}, ${plural(group.packages.length, 'package')} with alerts. Show in Attention`}
      onClick={() => showAlerts(row, group)}
    >
      <span className={cn('flex items-center gap-1', SEVERITY[top.severity].tone)}>
        {count} {top.severity}
        <ChevronRight aria-hidden />
      </span>
      <span className="type-hint">
        {plural(group.packages.length, 'package')}
        {group.coverage === 'partial' ? ', partly read' : ''}
      </span>
    </Button>
  )
}

/** The repository's name, and its owner with what kind of row it is. */
function RepositoryName({ row }: { row: OverviewRow }): React.JSX.Element {
  const [owner] = row.repository.split('/')
  const name = row.repository.slice(row.repository.indexOf('/') + 1)
  const marks = [
    row.role === 'tracked' ? 'tracked' : row.role === 'contribution' ? 'contribution' : null,
    row.fork ? 'fork' : null
  ].filter((mark) => mark !== null)
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate">{name}</span>
      <span className="type-hint truncate">{[owner, ...marks].join(' · ')}</span>
    </span>
  )
}

function Row({
  row,
  now,
  pullRequestsMissing,
  security,
  onOpen
}: {
  row: OverviewRow
  now: number
  pullRequestsMissing: number
  security: RepositoryGroup | undefined
  /** Opens a repository in the main pane, by its key, at one of its parts. */
  onOpen: (key: string, section: RepositorySection) => void
}): React.JSX.Element {
  const actions = repositoryActions(row, security, {
    open: () => onOpen(row.key, 'overview'),
    showRuns: { run: () => onOpen(row.key, 'actions'), movesFocus: true }
  })
  const header = useRef<HTMLButtonElement>(null)
  const expanded = useRepositoryHealthStore((state) => state.expanded === row.key)
  const setExpanded = useRepositoryHealthStore((state) => state.setExpanded)
  return (
    <li
      data-row
      aria-label={row.repository}
      className={cn('rounded-component', expanded && 'bg-hover', row.archived && 'opacity-80')}
    >
      <RepositoryContextMenu actions={actions} focusRow={() => header.current?.focus()}>
        <div className="flex items-start">
          <div className="flex min-w-0 flex-1 flex-col @2xl:grid @2xl:grid-cols-[minmax(0,1fr)_9rem] @2xl:items-start">
            <button
              ref={header}
              type="button"
              data-row-header="repository"
              data-key={row.key}
              aria-expanded={expanded}
              onClick={() => setExpanded(expanded ? null : row.key)}
              className="grid w-full grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1 rounded-component px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @2xl:grid-cols-[auto_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_6rem]"
            >
              {expanded ? (
                <ChevronDown className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
              ) : (
                <ChevronRight className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
              )}
              <RepositoryName row={row} />
              <span className="col-start-2 flex min-w-0 flex-col @2xl:col-start-auto">
                <Verdict row={row} />
                <span className="type-hint truncate">{targetLine(row)}</span>
              </span>
              <span className="type-description col-start-2 break-words @2xl:col-start-auto">
                {workLine(row)}
              </span>
              <span className="type-hint col-start-2 @2xl:col-start-auto @2xl:text-right">
                {row.changedAt === null ? '' : agoText(Date.parse(row.changedAt), now)}
              </span>
            </button>
            <SecurityCell row={row} group={security} />
          </div>
          <span className="pt-1 pr-1">
            <RepositoryActionsButton repository={row.repository} actions={actions} />
          </span>
        </div>
      </RepositoryContextMenu>
      {expanded ? (
        <RowDetails row={row} now={now} pullRequestsMissing={pullRequestsMissing} />
      ) : null}
    </li>
  )
}

/** When a read was synced, and whether that is a while ago. */
const synced = (at: string | null, now: number): string =>
  at === null
    ? 'not read yet'
    : `synced ${agoText(Date.parse(at), now)}${staleRead(at, now) ? ' (stale)' : ''}`

/** How each account's two reads went: the overview judges on both, each with its own time. */
function Freshness({
  sources,
  health,
  now
}: {
  sources: readonly AttentionSource[]
  health: readonly RepositoryHealthSource[]
  now: number
}): React.JSX.Element {
  return (
    <ul className="type-hint flex flex-col">
      {sources.map((source) => {
        const read = health.find(
          (each) =>
            each.account.host === source.account.host && each.account.login === source.account.login
        )
        const { read: readCount, total } = pullRequestsRead(source)
        return (
          <li key={`${source.account.host} ${source.account.login}`}>
            {source.account.login} · default branches {synced(read?.syncedAt ?? null, now)} · pull
            requests {synced(source.syncedAt, now)}
            {readCount < total ? `, ${readCount} of ${total} read` : ''}
          </li>
        )
      })}
    </ul>
  )
}

const problemWords = (problem: NonNullable<RepositoryHealthSource['problem']>): string =>
  problem.kind === 'rate-limited'
    ? 'GitHub’s rate limit is used up.'
    : problem.kind === 'offline'
      ? 'GitHub could not be reached.'
      : problem.message

const GAP_TONE: Record<CoverageGap['kind'], 'info' | 'warning'> = {
  'account-not-read': 'info',
  'listing-not-read': 'info',
  'listing-failed': 'warning',
  'owned-capped': 'info',
  'pull-requests-not-read': 'info',
  'pull-requests-failed': 'warning',
  'pull-requests-partial': 'info',
  'branches-failed': 'warning',
  'branches-not-read': 'info',
  'repositories-failed': 'warning'
}

/** A gap in the app's own words: the user's own login and counts, nothing GitHub said. */
function gapWords(gap: CoverageGap): string {
  const { login, host } = gap.account
  switch (gap.kind) {
    case 'account-not-read':
      return `gh is signed in as ${login} on ${host} now: its pull requests and repositories show once they are read. Refresh reads them.`
    case 'listing-not-read':
      return `${login}’s repositories haven’t been listed yet: the ones it owns don’t show until they are.`
    case 'listing-failed':
      return `The latest listing of ${login}’s repositories failed: those listed before show.`
    case 'owned-capped':
      return `${gap.listed} of ${gap.total} repositories ${login} owns were listed: the others don’t show.`
    case 'pull-requests-not-read':
      return `${login}’s open pull requests haven’t been read yet: repositories you only contribute to don’t show.`
    case 'pull-requests-failed':
      return `The latest read of ${login}’s open pull requests failed: repositories you contribute to may be missing, and no contribution is confirmed.`
    case 'pull-requests-partial':
      return `${gap.read} of ${gap.total} of ${login}’s open pull requests were read: repositories of the others don’t show, and ${gap.failuresConfirmed ? 'contributions aren’t confirmed unless failing' : 'no contribution is confirmed, as the read isn’t recent'}.`
    case 'branches-failed':
      return `The latest read of ${login}’s default branches failed: ${problemWords(gap.problem)} What shows was read before and isn’t confirmed.`
    case 'branches-not-read':
      return `${plural(gap.count, 'repository', 'repositories')} of ${login} aren’t read: a refresh reads at most ${HEALTH_READ_LIMIT}, those you track besides your own first.`
    default:
      return `The latest read of ${plural(gap.count, 'repository', 'repositories')} of ${login} failed: each shows its earlier read, if any, not confirmed.`
  }
}

const HEALTH_FILTERS: readonly { value: HealthFilter; label: string }[] = [
  { value: 'any', label: 'Any status' },
  { value: 'failing', label: 'Failing' },
  { value: 'running', label: 'Running' },
  { value: 'passing', label: 'Passing' },
  { value: 'no-checks', label: 'No checks' },
  { value: 'unconfirmed', label: 'Not confirmed' }
]

const ROLE_FILTERS: readonly { value: RoleFilter; label: string }[] = [
  { value: 'any', label: 'All types' },
  { value: 'owned', label: 'Owned' },
  // Tracked besides the account's own.
  { value: 'other-tracked', label: 'Other tracked' },
  { value: 'contribution', label: 'Contributions' },
  { value: 'fork', label: 'Forks' }
]

const SORTS: readonly { value: RepositorySort; label: string }[] = [
  { value: 'failures', label: 'Failures first' },
  { value: 'updated', label: 'Recently updated' },
  { value: 'name', label: 'Name' }
]

/** A repository's parts in the main pane, in order; a future lane adds its own here. */
const SECTIONS: readonly { section: RepositorySection; label: string }[] = [
  { section: 'overview', label: 'Overview' },
  { section: 'actions', label: 'Actions' },
  { section: 'releases', label: 'Releases' },
  { section: 'security', label: 'Security' }
]

/** The latest stable release main read with the default branch: a summary, not the history. */
function LatestReleasePart({ row, now }: { row: OverviewRow; now: number }): React.JSX.Element {
  const health = row.entry?.health ?? null
  const release = health?.release ?? null
  // The app's own words for why the latest read of it failed; an earlier read may still show.
  const problem = row.entry?.problem ?? null
  return (
    <section aria-label="Latest stable release" className="flex flex-col gap-2">
      <h3 className="type-group-label">Latest stable release</h3>
      <p className="type-hint">
        Summary: GitHub’s latest published release that isn’t a draft or prerelease, from the
        default branch’s read. Release history below lists earlier ones.
      </p>
      {row.role === 'contribution' ? (
        <p className="type-description">
          Releases aren’t read for repositories you only contribute to.
        </p>
      ) : row.archived ? (
        <p className="type-description">Archived: not read.</p>
      ) : health === null ? (
        <p className="type-description">{problem ?? 'Not read yet.'}</p>
      ) : (
        <>
          {problem === null ? null : (
            <p className="type-description text-warning">
              {problem} What shows is from the earlier read and isn’t confirmed.
            </p>
          )}
          {release === null ? (
            <p className="type-description">
              {row.confirmed
                ? 'None read: GitHub reported no stable release, or its tag isn’t a plain version name.'
                : 'None in the last read, which isn’t current: one may have been published since.'}
            </p>
          ) : (
            <p className="type-description flex flex-wrap items-center gap-x-3 gap-y-1">
              <Tag className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">
                {release.tag}
                {release.name === release.tag ? '' : ` · ${release.name}`}
              </span>
              <span className="type-hint">
                {agoText(Date.parse(release.publishedAt), now)}
                {row.confirmed ? '' : ' (not confirmed)'}
              </span>
              {release.url === null ? null : (
                <LinkButton url={release.url}>Open release</LinkButton>
              )}
            </p>
          )}
        </>
      )}
    </section>
  )
}

/**
 * A repository opened in the main pane: its verdict and every piece of evidence the row's details
 * show, its latest stable release with its release history, and its alerts. Back, or Escape,
 * returns to the list as it was.
 */
function RepositoryPage({
  row,
  section,
  now,
  pullRequestsMissing,
  security,
  notices
}: {
  row: OverviewRow
  section: RepositorySection
  now: number
  pullRequestsMissing: number
  security: RepositoryGroup | undefined
  /** Why what shows may not be current or complete, as the list says it. */
  notices: React.ReactNode
}): React.JSX.Element {
  const setSection = useRepositoryHealthStore((state) => state.setSection)
  const actions = repositoryActions(row, security, {
    open: null,
    // On the page only the part changes: focus goes back to the menu's button, as for any choice
    // that moves it nowhere, and there is nothing to show while Actions already does.
    showRuns: section === 'actions' ? null : { run: () => setSection('actions'), movesFocus: false }
  })
  const back = useRef<HTMLButtonElement>(null)
  const closeDetail = useRepositoryHealthStore((state) => state.closeDetail)
  useLayoutEffect(() => back.current?.focus(), [])
  const label = SECTIONS.find((each) => each.section === section)?.label ?? ''
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || keyKeptByControl(event)) return
        event.preventDefault()
        closeDetail()
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-separator px-5 py-2">
        <Button ref={back} size="sm" variant="outline" onClick={closeDetail}>
          <ArrowLeft aria-hidden />
          Back
        </Button>
        {/* The name keeps room before the controls give way: they wrap below it, and a long name
            wraps whole rather than being cut. */}
        <h2 className="type-section-title min-w-0 shrink grow basis-48 wrap-anywhere">
          {row.repository}
        </h2>
        <Choice
          label="Repository section"
          value={section}
          options={SECTIONS.map((each) => ({ value: each.section, label: each.label }))}
          onChange={setSection}
          className="@lg:hidden"
        />
        <ButtonGroup aria-label="Repository sections" className="hidden @lg:flex">
          {SECTIONS.map((each) => (
            <Button
              key={each.section}
              size="sm"
              variant="outline"
              aria-pressed={section === each.section}
              onClick={() => setSection(each.section)}
              className={cn(section === each.section && 'bg-selection-inactive')}
            >
              {each.label}
            </Button>
          ))}
        </ButtonGroup>
        <RepositoryActionsButton repository={row.repository} actions={actions} />
      </div>
      <div
        aria-label={`${row.repository}: ${label}`}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-3"
      >
        {notices}
        {section === 'overview' ? (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Verdict row={row} />
              <span className="type-hint">{targetLine(row)}</span>
              <span className="type-description">{workLine(row)}</span>
              {row.changedAt === null ? null : (
                <span className="type-hint">Updated {agoText(Date.parse(row.changedAt), now)}</span>
              )}
            </div>
            <RowDetails row={row} now={now} pullRequestsMissing={pullRequestsMissing} />
          </>
        ) : section === 'actions' ? (
          <ActionsRunsSection row={row} now={now} />
        ) : section === 'releases' ? (
          <>
            <LatestReleasePart row={row} now={now} />
            <ReleaseHistorySection row={row} now={now} />
          </>
        ) : (
          <section aria-label="Dependabot alerts" className="flex flex-col gap-2">
            <h3 className="type-group-label">Dependabot alerts</h3>
            <p className="type-hint">
              From the same read as Attention’s Security; alerts never change the checks verdict.
            </p>
            <SecurityCell row={row} group={security} />
          </section>
        )}
      </div>
    </div>
  )
}

/**
 * The GitHub view's Repositories destination: each owned and tracked repository's default branch
 * and each contribution's own pull requests, failures first, with the latest stable releases.
 * Healthy repositories show too; nothing here is added to Attention. The search, filters and
 * order only change what the table shows: nothing is read for them.
 */
export function RepositoriesView(): React.JSX.Element {
  useRepositoryHealth()
  const attention = useGitHubAttentionStore((state) => state.view)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const now = useGitHubAttentionStore((state) => state.now)
  const attentionRefreshing = useGitHubAttentionStore((state) => state.refreshing)
  const view = useRepositoryHealthStore((state) => state.view)
  const error = useRepositoryHealthStore((state) => state.error)
  const refreshing = useRepositoryHealthStore((state) => state.refreshing)
  const refreshAll = useRepositoryHealthStore((state) => state.refreshAll)
  const browse = useRepositoryHealthStore((state) => state.browse)
  const tab = useRepositoryHealthStore((state) => state.tab)
  const detail = useRepositoryHealthStore((state) => state.detail)
  const returnTo = useRepositoryHealthStore((state) => state.returnTo)
  const list = useRef<HTMLDivElement>(null)
  const store = useRepositoryHealthStore.getState
  const workspace = attention?.status === 'ready' ? attention.workspaceRepositories : []
  // Only what this opening's read confirms: nothing of an account gh no longer signs in as.
  const health = view?.status === 'ready' ? view.sources : []
  const { shown: sources, unmatched } = overviewAccounts(
    attention?.status === 'ready' ? attention.sources : [],
    health
  )
  const missing = new Map(
    sources.map((source) => {
      const { read, total } = pullRequestsRead(source)
      return [`${source.account.host} ${source.account.login}`, total - read] as const
    })
  )
  const all = overviewRows(sources, health, now)
  const rows = all.filter((row) => inOverviewScope(row, scope, workspace))
  const shownRows = browseRows(rows, browse)
  const searching = browse.query.trim() !== ''
  const matched = rows.filter((row) => matchesQuery(row, browse.query))
  const releases = recentReleases(matched, now)
  // Releases are read with the default branch: one not read lately may have a newer one.
  const matchedUnconfirmed = matched.some(
    (row) => row.role !== 'contribution' && !row.archived && !row.confirmed
  )
  const among = searching ? 'among the repositories that match the search' : 'in this scope'
  // A page stays open only while its repository is in scope, read for an account gh confirms.
  const detailRow = rowOf(rows, detail?.key ?? null)
  const shownHealth = health.filter((source) =>
    sources.some(
      (each) =>
        each.account.login === source.account.login && each.account.host === source.account.host
    )
  )
  // Anything not listed, read or current: the totals are of what was read, not of every repository.
  const gaps = coverageGaps(sources, unmatched, shownHealth, now)
  const incomplete = gaps.length > 0
  // Alerts come from the same read as Attention's, and only for accounts it confirms.
  const dependabot = useDependabotSources()
  const security = new Map(
    dependabotGroups(dependabot, { kind: 'all' }, '', workspace, now).map(
      (group) => [group.key.toLowerCase(), group] as const
    )
  )
  const busy = refreshing || attentionRefreshing
  // What isn't listed, read or current: on the list and on a repository's page alike.
  const readNotices = (
    <>
      {gaps.map((gap) => (
        <Notice
          key={`${gap.account.host} ${gap.account.login} ${gap.kind}`}
          tone={GAP_TONE[gap.kind]}
        >
          <p>{gapWords(gap)}</p>
        </Notice>
      ))}
      {error === null ? null : (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      {sources.length > 0 ? <Freshness sources={sources} health={health} now={now} /> : null}
    </>
  )
  const openPage = useCallback(
    (key: string, section: RepositorySection) =>
      useRepositoryHealthStore.getState().openDetail(key, list.current?.scrollTop ?? 0, section),
    []
  )

  useLayoutEffect(() => {
    // The page's repository left the scope or the accounts read: back to the list, focus left
    // where the change came from (another scope picked, say).
    if (detail === null || detailRow !== null) return
    useRepositoryHealthStore.getState().closeDetail()
    useRepositoryHealthStore.getState().restored()
  }, [detail, detailRow])
  useLayoutEffect(() => {
    const root = list.current
    if (detail !== null || returnTo === null || root === null) return
    root.scrollTop = returnTo.scrollTop
    // The row opened from, or the recent release whose history was opened.
    const header = [
      ...root.querySelectorAll<HTMLElement>('[data-row-header], [data-return-key]')
    ].find((each) => (each.dataset['key'] ?? each.dataset['returnKey']) === returnTo.key)
    ;(header ?? root).focus()
    useRepositoryHealthStore.getState().restored()
  }, [detail, returnTo])

  // A repository is named only once this opening's read shows it: never one of an account gh no
  // longer confirms.
  const scopeLabel =
    scope.kind === 'all'
      ? 'All tracked'
      : scope.kind === 'workspace'
        ? 'Current workspace'
        : all.some((row) => inWorkspace(row.key, [scope.repository]))
          ? scope.repository.slice(scope.repository.indexOf('/') + 1)
          : view === null
            ? ''
            : 'A repository not listed here'

  return (
    <div className="@container flex min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-separator px-5 py-3">
        {/* Narrow, the scope keeps some room and Refresh stays on the line: the reading status
            shows as a spinner, named for assistive technology. */}
        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-2 @lg:gap-x-4">
          <h1 className="type-page-title">Repositories</h1>
          <span className="type-description min-w-16 flex-1 truncate">{scopeLabel}</span>
          <div className="ml-auto flex shrink-0 items-center gap-2 @lg:gap-4">
            {busy ? (
              <span className="type-hint flex items-center gap-1.5">
                <Spinner className="size-3.5" aria-hidden />
                <span className="sr-only @lg:not-sr-only">Reading GitHub…</span>
              </span>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              aria-label="Refresh"
              disabled={busy || attention?.status !== 'ready'}
              onClick={() => void refreshAll()}
            >
              <RefreshCw aria-hidden />
            </Button>
          </div>
        </div>
      </header>
      {detail !== null && detailRow !== null ? (
        <RepositoryPage
          row={detailRow}
          section={detail.section}
          now={now}
          pullRequestsMissing={
            missing.get(`${detailRow.account.host} ${detailRow.account.login}`) ?? 0
          }
          security={security.get(detailRow.key.toLowerCase())}
          notices={readNotices}
        />
      ) : (
        <div
          ref={list}
          tabIndex={-1}
          aria-label="Repositories overview"
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-3 focus-visible:outline-none"
        >
          <p className="type-description">
            Tracked repositories by their default branch’s latest checks; repositories you only
            contribute to by your own pull requests’ checks.
          </p>
          {attention === null ||
          (attention.status === 'ready' && view === null && error === null) ? (
            <p className="type-description flex items-center gap-2">
              <Spinner className="size-4" aria-hidden /> Reading which accounts gh is signed in to…
            </p>
          ) : attention.status !== 'ready' || (view !== null && view.status !== 'ready') ? (
            <Notice tone="warning">
              <p>
                Repositories reads through the GitHub CLI, gh, signed in to github.com or a GitHub
                Enterprise Cloud host. Attention says what is missing.
              </p>
            </Notice>
          ) : null}
          {readNotices}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <ButtonGroup aria-label="Repositories list">
              {(
                [
                  ['health', 'Health'],
                  ['releases', 'Releases']
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  size="sm"
                  variant="outline"
                  aria-pressed={tab === value}
                  onClick={() => store().setTab(value)}
                  className={cn(tab === value && 'bg-selection-inactive')}
                >
                  {label}
                </Button>
              ))}
            </ButtonGroup>
            {/* Only over a listing this opening read: never a search of another account's. */}
            {sources.length === 0 ? null : (
              <label className="relative w-full @2xl:ml-auto @2xl:w-72">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  type="search"
                  aria-label="Find a repository"
                  placeholder="Find a repository…"
                  value={browse.query}
                  onChange={(event) => store().setBrowse({ query: event.target.value })}
                  onKeyDown={(event) => {
                    if (
                      event.key !== 'Escape' ||
                      event.nativeEvent.isComposing ||
                      browse.query === ''
                    )
                      return
                    event.preventDefault()
                    store().setBrowse({ query: '' })
                  }}
                  className="pl-8"
                />
              </label>
            )}
          </div>
          {tab === 'health' ? (
            <section
              aria-label="Repository health"
              className="flex flex-col gap-1"
              onKeyDown={onRowListKeyDown}
            >
              <h2 className="type-section-title">Repository health</h2>
              {sources.length === 0 ? null : (
                <div
                  role="group"
                  aria-label="Filters"
                  className="flex flex-wrap items-center gap-2 pb-1"
                >
                  <Choice
                    label="Status"
                    value={browse.health}
                    options={HEALTH_FILTERS}
                    onChange={(value) => store().setBrowse({ health: value })}
                  />
                  <Choice
                    label="Repository type"
                    value={browse.role}
                    options={ROLE_FILTERS}
                    onChange={(value) => store().setBrowse({ role: value })}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    aria-pressed={browse.hideNoChecks}
                    onClick={() => store().setBrowse({ hideNoChecks: !browse.hideNoChecks })}
                    className={cn(browse.hideNoChecks && 'bg-selection-inactive')}
                  >
                    Hide “No checks”
                  </Button>
                  <Choice
                    label="Sort"
                    value={browse.sort}
                    options={SORTS}
                    onChange={(value) => store().setBrowse({ sort: value })}
                  />
                  {browseNarrowed(browse) ? (
                    <Button size="sm" variant="ghost" onClick={() => store().clearBrowse()}>
                      Clear
                    </Button>
                  ) : null}
                </div>
              )}
              {rows.length === 0 ? null : (
                <p className="type-hint">
                  {shownRows.length === rows.length
                    ? plural(rows.length, 'repository', 'repositories')
                    : `${shownRows.length} of ${plural(rows.length, 'repository', 'repositories')}`}{' '}
                  in this scope
                  {browse.sort === 'updated'
                    ? ' · by the latest commit on the default branch, or your pull requests’ latest activity'
                    : ''}
                  {incomplete ? ' · not every repository was listed or read, as noted above' : ''}
                </p>
              )}
              {shownRows.length === 0 ? null : (
                <div className="hidden items-start border-b border-separator pb-1 type-hint @2xl:flex">
                  <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_9rem]">
                    <div className="grid grid-cols-[1rem_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_6rem] gap-x-2 px-3">
                      <span />
                      <span>Repository</span>
                      <span>Latest checks</span>
                      <span>Active work</span>
                      <span className="text-right">Updated</span>
                    </div>
                    <span>Security</span>
                  </div>
                  <span className="size-icon-button shrink-0 pr-1" />
                </div>
              )}
              {rows.length === 0 && sources.length > 0 ? (
                <p className="type-description px-3 py-2">
                  {incomplete
                    ? 'No repositories read in this scope. Not every repository was listed or read, as noted above: some may be missing.'
                    : 'No repositories in this scope.'}
                </p>
              ) : rows.length > 0 && shownRows.length === 0 ? (
                <div className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <p className="type-description">No repositories match the search and filters.</p>
                  <Button size="sm" variant="outline" onClick={() => store().clearBrowse()}>
                    Clear filters
                  </Button>
                </div>
              ) : (
                <ul className="flex flex-col">
                  {shownRows.map((row) => (
                    <Row
                      key={row.key}
                      row={row}
                      now={now}
                      pullRequestsMissing={
                        missing.get(`${row.account.host} ${row.account.login}`) ?? 0
                      }
                      security={security.get(row.key.toLowerCase())}
                      onOpen={openPage}
                    />
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <section aria-label="Recent releases" className="flex flex-col gap-1">
              <h2 className="type-section-title">Recent releases</h2>
              <p className="type-hint">
                A summary, not a feed: the latest stable release of each tracked repository, when
                published in the last {RECENT_RELEASE_DAYS} days. Version history lists a
                repository’s earlier releases.
              </p>
              {sources.length === 0 ? null : searching && matched.length === 0 ? (
                <p className="type-description">No repositories match the search.</p>
              ) : releases.length === 0 ? (
                <p className="type-description">
                  {matchedUnconfirmed
                    ? `None among the default branches read recently ${among}; those not read, or not lately, may have one.`
                    : `No stable release in the last ${RECENT_RELEASE_DAYS} days ${among}.`}
                </p>
              ) : (
                <ul className="flex flex-col">
                  {releases.map(({ row, release, confirmed }) => (
                    <li
                      key={row.key}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-separator py-2"
                    >
                      <Tag className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">
                          {row.repository} {release.tag}
                        </span>
                        {release.name === release.tag ? null : (
                          <span className="type-hint truncate">{release.name}</span>
                        )}
                      </span>
                      <span className="type-hint">
                        {agoText(Date.parse(release.publishedAt), now)}
                        {confirmed ? '' : ' (not confirmed)'}
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        data-return-key={row.key}
                        aria-label={`Version history of ${row.repository}`}
                        onClick={() => openPage(row.key, 'releases')}
                      >
                        Version history
                      </Button>
                      {release.url === null ? null : (
                        <LinkButton url={release.url}>Open release</LinkButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {releases.length > 0 && matchedUnconfirmed ? (
                <p className="type-hint">
                  Default branches not read, or not lately, {among} may have a release not listed.
                </p>
              ) : null}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
