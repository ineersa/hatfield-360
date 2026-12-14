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
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import { useRepositoryHealth, useRepositoryHealthStore } from '@/state/repository-health-store'
import { Notice } from './AttentionQueue'
import { staleRead } from '../../../../shared/github-attention'
import type { AttentionSource, PullRequestItem } from '../../../../shared/github-attention-api'
import {
  HEALTH_READ_LIMIT,
  type HeadCheck,
  RECENT_RELEASE_DAYS,
  type RepositoryHealthSource
} from '../../../../shared/repository-health-api'
import {
  inOverviewScope,
  type OverviewRow,
  overviewRows,
  pullRequestVerdict,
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
  const failing = row.pullRequests.filter(
    (each) => pullRequestVerdict(each.checks) === 'failing'
  ).length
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
  const loading = useRepositoryHealthStore((state) => state.view === null && state.error === null)
  const { Icon, tone, ...shown } = VERDICTS[row.verdict]
  // Until main answers this opening, nothing is said of a default branch read before.
  const label = loading && row.verdict === 'unread' ? 'Reading…' : shown.label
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
        const verdict = VERDICTS[pullRequestVerdict(each.checks)]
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
function RowDetails({ row, now }: { row: OverviewRow; now: number }): React.JSX.Element {
  const health = row.entry?.health ?? null
  const branch = health?.branch ?? null
  return (
    <div className="flex flex-col gap-3 border-t border-separator px-3 py-2">
      {row.entry?.problem ? (
        <p className="type-description text-warning">
          {row.entry.problem}
          {health === null
            ? ''
            : ` Shown is the read from ${agoText(Date.parse(row.entry.readAt ?? ''), now)}.`}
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

function Row({ row, now }: { row: OverviewRow; now: number }): React.JSX.Element {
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
      aria-label={row.repository}
      className={cn('rounded-component', expanded && 'bg-hover', row.archived && 'opacity-80')}
    >
      <button
        type="button"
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
      {expanded ? <RowDetails row={row} now={now} /> : null}
    </li>
  )
}

/** How each account's two reads went: the overview judges on both, each with its own time. */
function Freshness({
  sources,
  health,
  now
}: {
  sources: readonly AttentionSource[]
  /** Null until main answers this opening. */
  health: readonly RepositoryHealthSource[] | null
  now: number
}): React.JSX.Element {
  return (
    <ul className="type-hint flex flex-col">
      {sources.map((source) => {
        const read = health?.find(
          (each) =>
            each.account.host === source.account.host && each.account.login === source.account.login
        )
        const synced = (at: string | null | undefined): string =>
          at === null || at === undefined
            ? 'not read yet'
            : `synced ${agoText(Date.parse(at), now)}`
        return (
          <li key={`${source.account.host} ${source.account.login}`}>
            {source.account.login} · default branches{' '}
            {health === null ? 'reading…' : synced(read?.syncedAt)}
            {read !== undefined && staleRead(read.syncedAt, now) && read.syncedAt !== null
              ? ' (stale)'
              : ''}{' '}
            · pull requests {synced(source.syncedAt)}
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
  const sources = attention?.status === 'ready' ? attention.sources : []
  const workspace = attention?.status === 'ready' ? attention.workspaceRepositories : []
  const health = view?.status === 'ready' ? view.sources : []
  const rows = overviewRows(sources, health, now).filter((row) =>
    inOverviewScope(row, scope, workspace)
  )
  const releases = recentReleases(rows, now)
  const busy = refreshing || attentionRefreshing
  const scopeLabel =
    scope.kind === 'all'
      ? 'All tracked'
      : scope.kind === 'workspace'
        ? 'Current workspace'
        : scope.repository.slice(scope.repository.indexOf('/') + 1)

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
        {attention === null ? (
          <p className="type-description flex items-center gap-2">
            <Spinner className="size-4" aria-hidden /> Looking for gh…
          </p>
        ) : attention.status !== 'ready' ? (
          <Notice tone="warning">
            <p>
              Repositories reads through the GitHub CLI, gh, signed in to github.com or a GitHub
              Enterprise Cloud host. Attention says what is missing.
            </p>
          </Notice>
        ) : null}
        {error === null ? null : (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        )}
        {health.flatMap((source) => {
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
        {attention?.status === 'ready' ? (
          <Freshness sources={sources} health={view === null ? null : health} now={now} />
        ) : null}
        <section aria-label="Repository health" className="flex flex-col gap-1">
          <h2 className="type-section-title">Repository health</h2>
          {rows.length === 0 ? null : (
            <div className="hidden grid-cols-[1rem_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_6rem] gap-x-2 border-b border-separator px-3 pb-1 type-hint @2xl:grid">
              <span />
              <span>Repository</span>
              <span>Latest checks</span>
              <span>Active work</span>
              <span className="text-right">Updated</span>
            </div>
          )}
          {rows.length === 0 && attention?.status === 'ready' ? (
            <p className="type-description px-3 py-2">No repositories in this scope.</p>
          ) : (
            <ul className="flex flex-col">
              {rows.map((row) => (
                <Row key={row.key} row={row} now={now} />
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
          {releases.length === 0 ? (
            <p className="type-description">No recent releases in this scope.</p>
          ) : (
            <ul className="flex flex-col">
              {releases.map(({ row, release }) => (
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
                  <span className="type-hint">{agoText(Date.parse(release.publishedAt), now)}</span>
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
