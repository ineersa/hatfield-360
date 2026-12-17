import {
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
  Tag
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { useDependabotStore } from '@/state/dependabot-store'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import { useRepositoryHealth, useRepositoryHealthStore } from '@/state/repository-health-store'
import { COVERAGE, SEVERITY, useDependabotSources } from './DependabotSection'
import { Notice } from './Notice'
import { onRowListKeyDown } from './row-list-keys'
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

const open = (url: string): void =>
  void window.desktop.openWebLink(url).catch(() => console.error('Opening the link failed.'))

function LinkButton({ url, children }: { url: string; children: string }): React.JSX.Element {
  return (
    <Button size="xs" variant="ghost" onClick={() => open(url)}>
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

/** Shows the repository's alerts on Attention, under Security, scoped to it and opened. */
function showAlerts(row: OverviewRow, group: RepositoryGroup): void {
  const attention = useGitHubAttentionStore.getState()
  attention.setScope({ kind: 'repository', repository: row.key })
  // Security opens with its search empty, even from Security: the queue's own search is kept.
  attention.setSecurity()
  useDependabotStore.getState().showRepository(group.key.toLowerCase())
  attention.setDestination('attention')
}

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

function Row({
  row,
  now,
  pullRequestsMissing,
  security
}: {
  row: OverviewRow
  now: number
  pullRequestsMissing: number
  security: RepositoryGroup | undefined
}): React.JSX.Element {
  const expanded = useRepositoryHealthStore((state) => state.expanded === row.key)
  const setExpanded = useRepositoryHealthStore((state) => state.setExpanded)
  const [owner] = row.repository.split('/')
  const name = row.repository.slice(row.repository.indexOf('/') + 1)
  const marks = [
    row.role === 'pinned' ? 'pinned' : row.role === 'contribution' ? 'contribution' : null,
    row.fork ? 'fork' : null
  ].filter((mark) => mark !== null)
  return (
    <li
      data-row
      aria-label={row.repository}
      className={cn('rounded-component', expanded && 'bg-hover', row.archived && 'opacity-80')}
    >
      <div className="flex flex-col @2xl:grid @2xl:grid-cols-[minmax(0,1fr)_9rem] @2xl:items-start">
        <button
          type="button"
          data-row-header="repository"
          aria-expanded={expanded}
          onClick={() => setExpanded(expanded ? null : row.key)}
          className="grid w-full grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1 rounded-component px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @2xl:grid-cols-[auto_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_6rem]"
        >
          {expanded ? (
            <ChevronDown className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRight className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
          )}
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{name}</span>
            <span className="type-hint truncate">{[owner, ...marks].join(' · ')}</span>
          </span>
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

const problemWords = (source: RepositoryHealthSource): string | null =>
  source.problem === null
    ? null
    : source.problem.kind === 'rate-limited'
      ? 'GitHub’s rate limit is used up.'
      : source.problem.kind === 'offline'
        ? 'GitHub could not be reached.'
        : source.problem.message

/**
 * The GitHub view's Repositories destination: each owned and pinned repository's default branch
 * and each contribution's own pull requests, failures first, with the latest stable releases.
 * Healthy repositories show too; nothing here is added to Attention.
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
  const releases = recentReleases(rows, now)
  // Alerts come from the same read as Attention's, and only for accounts it confirms.
  const dependabot = useDependabotSources()
  const security = new Map(
    dependabotGroups(dependabot, { kind: 'all' }, '', workspace, now).map(
      (group) => [group.key.toLowerCase(), group] as const
    )
  )
  const busy = refreshing || attentionRefreshing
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
        <h1 className="type-page-title">Repositories</h1>
        <span className="type-description min-w-0 flex-1 truncate">{scopeLabel}</span>
        {busy ? (
          <span className="type-hint flex items-center gap-1.5">
            <Spinner className="size-3.5" aria-hidden />
            Reading GitHub…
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
      </header>
      <div
        aria-label="Repositories overview"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-3"
      >
        <p className="type-description">
          Your repositories and pinned ones by their default branch’s latest checks; repositories
          you only contribute to by your own pull requests’ checks.
        </p>
        {attention === null || (attention.status === 'ready' && view === null && error === null) ? (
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
        {unmatched.map((account) => (
          <Notice key={`${account.host} ${account.login} unmatched`} tone="info">
            <p>
              gh is signed in as {account.login} on {account.host} now: its pull requests and
              repositories show once they are read. Refresh reads them.
            </p>
          </Notice>
        ))}
        {sources.flatMap((source) => {
          const { incoming, account } = source
          const notices = [
            incoming.problem === null ? null : (
              <Notice key={`${account.login} discovery`} tone="warning">
                <p>
                  The latest listing of {account.login}’s repositories failed: those listed before
                  show.
                </p>
              </Notice>
            ),
            incoming.ownedTotal > incoming.owned.length ? (
              <Notice key={`${account.login} owned`} tone="info">
                <p>
                  {incoming.owned.length} of {incoming.ownedTotal} repositories {account.login} owns
                  were listed: the others don’t show.
                </p>
              </Notice>
            ) : null,
            (missing.get(`${account.host} ${account.login}`) ?? 0) > 0 ? (
              <Notice key={`${account.login} pull requests`} tone="info">
                <p>
                  {pullRequestsRead(source).read} of {pullRequestsRead(source).total} of{' '}
                  {account.login}’s open pull requests were read: repositories of the others don’t
                  show, and contributions aren’t confirmed unless failing.
                </p>
              </Notice>
            ) : null
          ]
          return notices.filter((each) => each !== null)
        })}
        {error === null ? null : (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        )}
        {health
          .filter((source) =>
            sources.some(
              (each) =>
                each.account.login === source.account.login &&
                each.account.host === source.account.host
            )
          )
          .flatMap((source) => {
            const problem = problemWords(source)
            return [
              problem === null ? null : (
                <Notice key={`${source.account.login} problem`} tone="warning">
                  <p>
                    The latest read of {source.account.login}’s default branches failed: {problem}{' '}
                    What shows was read before and isn’t confirmed.
                  </p>
                </Notice>
              ),
              source.unread === 0 ? null : (
                <Notice key={`${source.account.login} unread`} tone="info">
                  <p>
                    {plural(source.unread, 'repository', 'repositories')} of {source.account.login}{' '}
                    aren’t read: a refresh reads at most {HEALTH_READ_LIMIT}, pinned ones first.
                  </p>
                </Notice>
              )
            ].filter((each) => each !== null)
          })}
        {sources.length > 0 ? <Freshness sources={sources} health={health} now={now} /> : null}
        <section
          aria-label="Repository health"
          className="flex flex-col gap-1"
          onKeyDown={onRowListKeyDown}
        >
          <h2 className="type-section-title">Repository health</h2>
          {rows.length === 0 ? null : (
            <div className="hidden grid-cols-[minmax(0,1fr)_9rem] border-b border-separator pb-1 type-hint @2xl:grid">
              <div className="grid grid-cols-[1rem_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_6rem] gap-x-2 px-3">
                <span />
                <span>Repository</span>
                <span>Latest checks</span>
                <span>Active work</span>
                <span className="text-right">Updated</span>
              </div>
              <span>Security</span>
            </div>
          )}
          {rows.length === 0 && sources.length > 0 ? (
            <p className="type-description px-3 py-2">No repositories in this scope.</p>
          ) : (
            <ul className="flex flex-col">
              {rows.map((row) => (
                <Row
                  key={row.key}
                  row={row}
                  now={now}
                  pullRequestsMissing={missing.get(`${row.account.host} ${row.account.login}`) ?? 0}
                  security={security.get(row.key.toLowerCase())}
                />
              ))}
            </ul>
          )}
        </section>
        <section aria-label="Recent releases" className="flex flex-col gap-1">
          <h2 className="type-section-title">Recent releases</h2>
          <p className="type-hint">
            The latest stable release of each repository you own or pin, when published in the last{' '}
            {RECENT_RELEASE_DAYS} days.
          </p>
          {sources.length === 0 ? null : releases.length === 0 ? (
            <p className="type-description">
              {rows.some((row) => row.role !== 'contribution' && !row.archived && !row.confirmed)
                ? `None among the default branches read recently; those not read, or not lately, may have one.`
                : `No stable release in the last ${RECENT_RELEASE_DAYS} days in this scope.`}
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
                      {row.repository.slice(row.repository.indexOf('/') + 1)} {release.tag}
                    </span>
                    {release.name === release.tag ? null : (
                      <span className="type-hint truncate">{release.name}</span>
                    )}
                  </span>
                  <span className="type-hint">
                    {agoText(Date.parse(release.publishedAt), now)}
                    {confirmed ? '' : ' (not confirmed)'}
                  </span>
                  {release.url === null ? null : (
                    <LinkButton url={release.url}>Open release</LinkButton>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
