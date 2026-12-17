import { ChevronDown, ChevronRight, RefreshCw, Search } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { CopyableCommand } from '@/components/git/CopyableCommand'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { refreshAttention } from '@/state/dependabot-store'
import {
  attentionRefresh,
  type QueueSection,
  useAttentionView,
  useGitHubAttentionStore
} from '@/state/github-attention-store'
import { useGitHubBriefStore } from '@/state/github-brief-store'
import {
  counted,
  type ItemFilter,
  queueGroups,
  type QueueEntry,
  type QueueGroups,
  repositoryIdentity,
  repositoryOf
} from '../../../../shared/github-attention'
import { AUTHORED_LIMIT, type AttentionSource } from '../../../../shared/github-attention-api'
import { briefBasis, briefEntries } from '../../../../shared/github-brief'
import { AttentionBrief, BriefButton } from './AttentionBrief'
import { AttentionRow } from './AttentionRow'
import { AuthoredIssues } from './AuthoredIssues'
import { ManageSourcesDialog } from './ManageSourcesDialog'
import { Notice } from './Notice'
import { keyKeptByControl } from './row-list-keys'
import { DependabotSection } from './DependabotSection'

const SECTIONS: { section: QueueSection; title: string }[] = [
  { section: 'needs-you', title: 'Needs you' },
  { section: 'waiting', title: 'Waiting on others' },
  { section: 'quiet', title: 'Quiet for 14+ days' },
  { section: 'uncertain', title: 'May be tasks' },
  { section: 'set-aside', title: 'Reviewed and snoozed' }
]

/**
 * How many rows a section counts: issues the latest read didn't confirm are shown, marked, but
 * not counted, and said apart.
 */
function SectionCount({ entries }: { entries: readonly QueueEntry[] }): React.JSX.Element {
  const confirmed = entries.filter((entry) => counted(entry.item)).length
  const unconfirmed = entries.length - confirmed
  return (
    <span className="type-hint">
      {confirmed}
      {unconfirmed > 0 ? ` · ${unconfirmed} unconfirmed` : ''}
    </span>
  )
}

/** What went wrong with an account's latest refresh, and what the queue shows instead. */
function SourceNotices({
  source,
  now
}: {
  source: AttentionSource
  now: number
}): React.JSX.Element {
  const who = `${source.account.login} on ${source.account.host}`
  const synced =
    source.syncedAt === null
      ? 'Nothing has been read yet.'
      : `Showing what was read ${agoText(Date.parse(source.syncedAt), now)}.`
  const { problem } = source
  const pullRequests = source.items.filter((item) => item.kind === 'pull-request').length
  return (
    <>
      {problem?.kind === 'rate-limited' ? (
        <Notice tone="warning">
          <p>
            GitHub’s rate limit for {who} is used up; try again later. {synced}
          </p>
        </Notice>
      ) : problem?.kind === 'offline' ? (
        <Notice tone="warning">
          <p>
            GitHub could not be reached for {who}. {synced}
          </p>
        </Notice>
      ) : problem?.kind === 'failed' ? (
        <Notice tone="error">
          <p>
            Reading pull requests for {who} failed: {problem.message} {synced}
          </p>
        </Notice>
      ) : null}
      {source.total > pullRequests ? (
        <Notice tone="info">
          <p>
            Showing the {pullRequests} most recently updated of {source.total} open pull requests by{' '}
            {who}; the rest are not in this queue.
          </p>
        </Notice>
      ) : null}
      <IncomingNotices source={source} now={now} />
    </>
  )
}

/** Up to three repositories by name, and how many more. */
const names = (list: readonly { repository: string }[]): string =>
  list.length > 3
    ? `${list
        .slice(0, 3)
        .map((each) => each.repository)
        .join(', ')} and ${list.length - 3} more`
    : list.map((each) => each.repository).join(', ')

/**
 * What the latest read of the account's incoming issues missed: it failed as a whole, some
 * repositories couldn't be read, or more of their issues may be in the window than were read.
 */
function IncomingNotices({
  source,
  now
}: {
  source: AttentionSource
  now: number
}): React.JSX.Element | null {
  const { incoming, account } = source
  const who = `${account.login} on ${account.host}`
  const failed = incoming.repositories.filter((each) => each.problem !== null)
  const partial = incoming.repositories.filter((each) => each.partial)
  const shown =
    incoming.syncedAt === null
      ? 'No issues have been read yet.'
      : `Issues shown are those read ${agoText(Date.parse(incoming.syncedAt), now)}, marked unconfirmed.`
  if (incoming.problem === null && failed.length === 0 && partial.length === 0) return null
  return (
    <Notice tone="warning">
      {incoming.problem === null ? null : (
        <p>
          Reading incoming issues for {who} failed:{' '}
          {incoming.problem.kind === 'failed'
            ? incoming.problem.message
            : incoming.problem.kind === 'offline'
              ? 'GitHub could not be reached.'
              : 'GitHub’s rate limit is used up.'}{' '}
          {shown}
        </p>
      )}
      {failed.length === 0 ? null : (
        <p>
          {names(failed)} couldn’t be read; any of {failed.length === 1 ? 'its' : 'their'} issues
          shown are from an earlier read, marked unconfirmed.
        </p>
      )}
      {partial.length === 0 ? null : (
        <p>
          {names(partial)} {partial.length === 1 ? 'has' : 'have'} more recent issues than were
          read; earlier unseen ones stay, marked unconfirmed.
        </p>
      )}
    </Notice>
  )
}

const FILTERS: { filter: ItemFilter; label: string }[] = [
  { filter: 'all', label: 'All' },
  { filter: 'pull-requests', label: 'Pull requests' },
  { filter: 'issues', label: 'Issues' }
]

/** The Show buttons as one labelled picker, where the main area is too narrow for them. */
function ShowPicker(): React.JSX.Element {
  const filter = useGitHubAttentionStore((state) => state.filter)
  const security = useGitHubAttentionStore((state) => state.security)
  const setFilter = useGitHubAttentionStore((state) => state.setFilter)
  const setSecurity = useGitHubAttentionStore((state) => state.setSecurity)
  return (
    <Select
      value={security ? 'security' : filter}
      onValueChange={(value) => {
        if (value === 'security') setSecurity()
        else {
          const chosen = FILTERS.find((each) => each.filter === value)
          if (chosen) setFilter(chosen.filter)
        }
      }}
    >
      <SelectTrigger size="sm" aria-label="Show" className="shrink-0 @lg:hidden">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {FILTERS.map((each) => (
          <SelectItem key={each.filter} value={each.filter}>
            {each.label}
          </SelectItem>
        ))}
        <SelectItem value="security">Security</SelectItem>
      </SelectContent>
    </Select>
  )
}

/** Why there is no queue at all: no gh, signed out, or gh failing. */
function Unavailable(): React.JSX.Element | null {
  const view = useGitHubAttentionStore((state) => state.view)
  if (view?.status === 'no-gh')
    return (
      <Notice tone="warning">
        <p>
          Attention lists your pull requests and incoming issues through the GitHub CLI, gh, on your
          shell’s PATH.
        </p>
        <p className="type-description">Install it from cli.github.com, sign in, then refresh:</p>
        <CopyableCommand command="gh auth login" />
      </Notice>
    )
  if (view?.status === 'signed-out')
    return (
      <Notice tone="warning">
        <p>
          gh isn’t signed in to github.com or a GitHub Enterprise Cloud host. Sign in, then refresh:
        </p>
        <CopyableCommand command="gh auth login" />
      </Notice>
    )
  if (view?.status === 'failed')
    return (
      <Notice tone="error">
        <p>gh couldn’t say which account it is signed in to: {view.message}</p>
      </Notice>
    )
  return null
}

const brief = (): void => void useGitHubBriefStore.getState().prepare()

const pressed = (on: boolean): string | false => on && 'bg-selection-inactive'

/**
 * Created by me's own narrowing: every repository, the workspace's, or one of the repositories its
 * listing holds, some of which no other view knows. Those are offered here only, never in the side
 * panel, and the choice goes when Created by me does.
 */
function AuthoredScope({ scopeLabel }: { scopeLabel: string }): React.JSX.Element {
  const authored = useGitHubAttentionStore((state) => state.authored)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const store = useGitHubAttentionStore.getState
  const named = new Map<string, string>()
  for (const read of Object.values(authored))
    for (const item of read.listing?.items ?? [])
      named.set(repositoryIdentity(repositoryOf(item)), repositoryOf(item))
  if (scope.kind === 'repository') named.set(repositoryIdentity(scope.repository), scope.repository)
  const value = scope.kind === 'repository' ? repositoryIdentity(scope.repository) : scope.kind
  return (
    <Select
      value={value}
      onValueChange={(choice) =>
        store().setScope(
          choice === 'all' || choice === 'workspace'
            ? { kind: choice }
            : { kind: 'repository', repository: named.get(choice) ?? choice }
        )
      }
    >
      <SelectTrigger
        size="sm"
        aria-label="Repository"
        title={scopeLabel}
        className="max-w-64 min-w-0"
      >
        <SelectValue>{scopeLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All repositories</SelectItem>
        <SelectItem value="workspace">Current workspace</SelectItem>
        {[...named]
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([key, repository]) => (
            <SelectItem key={key} value={key} title={repository}>
              {repository.slice(repository.indexOf('/') + 1)}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  )
}

/**
 * Issues' two views side by side, with what each lists and how far, and Created by me's state and
 * task filter. Each count is its own view's: neither includes the other's issues.
 */
function IssuesBar({
  incoming,
  scopeLabel
}: {
  /** Null until incoming issues were read for an account. */
  incoming: number | null
  scopeLabel: string
}): React.JSX.Element {
  const issues = useGitHubAttentionStore((state) => state.issues)
  const authored = useGitHubAttentionStore((state) => state.authored)
  const authoredState = useGitHubAttentionStore((state) => state.authoredState)
  const hideTasks = useGitHubAttentionStore((state) => state.hideTasks)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const store = useGitHubAttentionStore.getState
  const mine = issues === 'authored'
  const reads = Object.values(authored)
  const own =
    reads.length > 0 && reads.every((read) => read.listing !== null)
      ? reads.reduce((sum, read) => sum + (read.listing?.total ?? 0), 0)
      : null
  const accounts = reads.map((read) => `${read.account.login} on ${read.account.host}`).join(', ')
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-separator px-5 py-2">
      <ButtonGroup aria-label="Issues" aria-describedby="issues-scope">
        <Button
          size="sm"
          variant="outline"
          aria-pressed={!mine}
          onClick={() => store().setIssues('incoming')}
          className={cn(pressed(!mine))}
        >
          Incoming
          {incoming === null ? null : <span className="type-hint">{incoming}</span>}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={mine}
          onClick={() => store().setIssues('authored')}
          className={cn(pressed(mine))}
        >
          Created by me
          {mine && own !== null ? <span className="type-hint">{own}</span> : null}
        </Button>
      </ButtonGroup>
      {mine ? (
        <>
          <ButtonGroup aria-label="Issue state">
            {(['open', 'closed'] as const).map((each) => (
              <Button
                key={each}
                size="sm"
                variant="outline"
                aria-pressed={authoredState === each}
                onClick={() => store().setAuthoredState(each)}
                className={cn(pressed(authoredState === each))}
              >
                {each === 'open' ? 'Open' : 'Closed'}
              </Button>
            ))}
          </ButtonGroup>
          <Button
            size="sm"
            variant="outline"
            aria-pressed={hideTasks}
            onClick={() => store().setHideTasks(!hideTasks)}
            className={cn(pressed(hideTasks))}
          >
            Hide workflow tasks
          </Button>
          <AuthoredScope scopeLabel={scopeLabel} />
        </>
      ) : null}
      {/* Narrow, the rows keep the room: what each view lists is read out, and Repository names the
          scope. */}
      <p id="issues-scope" className="type-description sr-only basis-full @lg:not-sr-only">
        {mine
          ? `Issues you opened in any repository ${accounts === '' ? 'your account' : accounts} can see, other people’s included, most recently updated first, up to ${AUTHORED_LIMIT}; pull requests aren’t listed. ${scope.kind === 'all' ? 'All repositories.' : `Narrowed to ${scopeLabel}.`} Read from GitHub when shown and kept only while it shows.`
          : 'Opened by others in repositories you own or pin: the newest 20 open issues of each. Your own issues and identified workflow tasks aren’t listed here.'}
      </p>
    </div>
  )
}

/**
 * The GitHub view's main area: the signed-in user's open pull requests, grouped by who has to act,
 * most pressing first. Rows expand in place; Reviewed and Snooze set one aside on this machine.
 */
export function AttentionQueue(): React.JSX.Element {
  const view = useGitHubAttentionStore((state) => state.view)
  const refreshing = useGitHubAttentionStore((state) => state.refreshing)
  // Refresh's busy state and words, shared with the side panel's.
  const refreshBusy = useGitHubAttentionStore((state) => attentionRefresh(state).busy)
  const refreshStatus = useGitHubAttentionStore((state) => attentionRefresh(state).status)
  const refreshTip = useGitHubAttentionStore((state) => attentionRefresh(state).tip)
  const error = useGitHubAttentionStore((state) => state.error)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const filter = useGitHubAttentionStore((state) => state.filter)
  const security = useGitHubAttentionStore((state) => state.security)
  const query = useGitHubAttentionStore((state) => state.query)
  const securityQuery = useGitHubAttentionStore((state) => state.securityQuery)
  const issues = useGitHubAttentionStore((state) => state.issues)
  const authoredQuery = useGitHubAttentionStore((state) => state.authoredQuery)
  const [managing, setManaging] = useState(false)
  const manageButton = useRef<HTMLButtonElement>(null)
  const selected = useGitHubAttentionStore((state) => state.selected)
  const expanded = useGitHubAttentionStore((state) => state.expanded)
  const collapsed = useGitHubAttentionStore((state) => state.collapsed)
  const undo = useGitHubAttentionStore((state) => state.undo)
  const notice = useGitHubAttentionStore((state) => state.notice)
  const focus = useGitHubAttentionStore((state) => state.focus)
  const now = useGitHubAttentionStore((state) => state.now)
  const store = useGitHubAttentionStore.getState
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const list = useRef<HTMLDivElement>(null)
  useAttentionView()

  // Leaving the view ends its brief: main forgets the preview, and a late answer is dropped.
  useEffect(() => () => useGitHubBriefStore.getState().close(), [])

  // A triage or Undo rendered: focus goes to the row it named, or to the list when that's gone.
  useEffect(() => {
    if (focus === null) return
    const row = focus.key === null ? undefined : rows.current.get(focus.key)
    if (row) row.focus()
    else list.current?.focus()
    store().focused(row ? focus.key : null)
  }, [focus, store])

  const sources = view?.status === 'ready' ? view.sources : []
  const workspace = view?.status === 'ready' ? view.workspaceRepositories : []
  const groups = queueGroups(sources, scope, filter, query, workspace, now)
  const searching = query.trim() !== ''
  const open = (section: QueueSection): boolean => searching || !collapsed[section]
  // The rows on screen, in order, for the arrow keys.
  const visible: QueueEntry[] = SECTIONS.flatMap(({ section }) =>
    open(section) ? groups[section] : []
  )
  const shownCount = SECTIONS.reduce((sum, { section }) => sum + groups[section].length, 0)
  const everyItem = sources.reduce(
    (sum, source) =>
      sum +
      source.items.filter(
        (item) => filter === 'all' || (filter === 'issues') === (item.kind === 'issue')
      ).length,
    0
  )
  const things =
    filter === 'issues'
      ? 'incoming issues'
      : filter === 'pull-requests'
        ? 'open pull requests'
        : 'open pull requests or incoming issues'
  const unreadIssues =
    filter !== 'pull-requests' && sources.some((source) => source.incoming.syncedAt === null)
  // Pull requests and issues are read apart: what the filter shows may not have been read yet.
  const neverRead =
    sources.length > 0 &&
    sources.every(
      (source) =>
        (filter === 'issues' || source.syncedAt === null) &&
        (filter === 'pull-requests' || source.incoming.syncedAt === null)
    )
  // Created by me lists the user's own issues, not tracked repositories': it never queues.
  const authored = filter === 'issues' && !security && issues === 'authored'
  // Incoming's count: confirmed issues in the scope, not set aside or possibly tasks.
  const incomingGroups = queueGroups(sources, scope, 'issues', '', workspace, now)
  const incomingCount = [
    ...incomingGroups['needs-you'],
    ...incomingGroups.waiting,
    ...incomingGroups.quiet
  ].filter((entry) => counted(entry.item)).length
  const scopeLabel =
    scope.kind === 'all'
      ? authored
        ? 'All repositories'
        : 'All tracked'
      : scope.kind === 'workspace'
        ? 'Current workspace'
        : scope.repository.slice(scope.repository.indexOf('/') + 1)

  // A brief is out of date judged on what it was asked for, not the filter, search or sections
  // shown now.
  const briefRequest = useGitHubBriefStore((state) => state.request)
  // Where a source is, pull request or issue, whatever the filter and search hide.
  const unfiltered = queueGroups(sources, scope, 'all', '', workspace, now)
  const sectionOf = (key: string): QueueSection | undefined =>
    SECTIONS.find(({ section }) => unfiltered[section].some((entry) => entry.item.key === key))
      ?.section
  const reveal = (key: string): void => {
    const section = sectionOf(key)
    if (section === undefined) return
    const shown = (groupsNow: QueueGroups): boolean =>
      groupsNow[section].some((entry) => entry.item.key === key)
    // Each of the filter and the search is cleared only when it is what hides the item.
    store().reveal(key, section, {
      clearQuery: !shown(queueGroups(sources, scope, 'all', query, workspace, now)),
      showAll: !shown(queueGroups(sources, scope, filter, '', workspace, now))
    })
  }

  const focusRow = (key: string): void => {
    store().select(key)
    rows.current.get(key)?.focus()
  }
  // The list's keys only: the search and toolbar keep theirs, as do a row's details, a menu over
  // the queue (Snooze), Dependabot's own rows and Created by me's.
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const { target } = event
    if (
      keyKeptByControl(event) ||
      // Created by me's rows have keys of their own.
      authored ||
      !(target instanceof Element) ||
      target.closest('section[aria-label="Dependabot"]') !== null
    )
      return
    const index = visible.findIndex((entry) => entry.item.key === selected)
    if (event.key === 'Escape' && expanded !== null) {
      const key = expanded
      store().setExpanded(null)
      focusRow(key)
    } else if (
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      (target === event.currentTarget || target.matches('[data-key], h2 > button'))
    ) {
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next =
        visible[index === -1 ? 0 : Math.min(visible.length - 1, Math.max(0, index + step))]
      if (next) focusRow(next.item.key)
    } else return
    event.preventDefault()
  }

  return (
    <div className="@container flex min-w-0 flex-1 flex-col">
      {/* The title and actions on one line, what shows and the search on another when they don't fit. */}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-separator px-5 py-3">
        {/* Narrow, the scope keeps some room: the reading status and Brief me show as icons, named
            for assistive technology, and the actions wrap below before the scope disappears. */}
        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-2 @lg:gap-x-4">
          <h1 className="type-page-title">Attention</h1>
          <span className="type-description min-w-16 flex-1 truncate">{scopeLabel}</span>
          <div className="ml-auto flex shrink-0 items-center gap-2 @lg:gap-4">
            {refreshBusy ? (
              <span className="type-hint flex items-center gap-1.5">
                <Spinner className="size-3.5" aria-hidden />
                <span className="sr-only @lg:not-sr-only">{refreshStatus}</span>
              </span>
            ) : null}
            {view?.status === 'ready' && !security && !authored ? (
              <BriefButton onBrief={brief} />
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              aria-label="Refresh"
              title={refreshTip}
              disabled={refreshBusy || view?.status === undefined}
              onClick={() => void refreshAttention()}
            >
              <RefreshCw aria-hidden />
            </Button>
          </div>
        </div>
        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-2 @4xl:flex-none">
          <ShowPicker />
          <ButtonGroup aria-label="Show" className="hidden @lg:flex">
            {FILTERS.map((each) => (
              <Button
                key={each.filter}
                size="sm"
                variant="outline"
                aria-pressed={!security && filter === each.filter}
                onClick={() => store().setFilter(each.filter)}
                className={cn(!security && filter === each.filter && 'bg-selection-inactive')}
              >
                {each.label}
              </Button>
            ))}
            <Button
              size="sm"
              variant="outline"
              aria-pressed={security}
              onClick={() => store().setSecurity()}
              className={cn(security && 'bg-selection-inactive')}
            >
              Security
            </Button>
          </ButtonGroup>
          <label className="relative w-40 min-w-0 grow @4xl:w-72 @4xl:grow-0">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              type="search"
              aria-label={
                security
                  ? 'Find a Dependabot alert'
                  : authored
                    ? 'Find one of your issues'
                    : 'Find a pull request or issue'
              }
              placeholder={
                security ? 'Find a repo, package or advisory…' : 'Find a title, repo or #…'
              }
              value={security ? securityQuery : authored ? authoredQuery : query}
              onChange={(event) =>
                security
                  ? store().setSecurityQuery(event.target.value)
                  : authored
                    ? store().setAuthoredQuery(event.target.value)
                    : store().setQuery(event.target.value)
              }
              onKeyDown={(event) => {
                // Escape empties this search alone; the rows, and the other searches, stay as they are.
                if (
                  event.key !== 'Escape' ||
                  event.nativeEvent.isComposing ||
                  (security ? securityQuery : authored ? authoredQuery : query) === ''
                )
                  return
                event.preventDefault()
                if (security) store().setSecurityQuery('')
                else if (authored) store().setAuthoredQuery('')
                else store().setQuery('')
              }}
              className="pl-8"
            />
          </label>
        </div>
      </header>
      {filter === 'issues' && !security ? (
        <IssuesBar
          incoming={
            sources.some((source) => source.incoming.syncedAt !== null) ? incomingCount : null
          }
          scopeLabel={scopeLabel}
        />
      ) : null}
      <div
        ref={list}
        tabIndex={-1}
        aria-label="Attention queue"
        onKeyDown={onKeyDown}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-3 focus-visible:outline-none"
      >
        {view === null && error === null ? (
          <p className="type-description flex items-center gap-2">
            <Spinner className="size-4" aria-hidden /> Looking for gh…
          </p>
        ) : null}
        {error === null ? null : (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        )}
        <Unavailable />
        {security ? <DependabotSection only /> : null}
        {authored && view?.status === 'ready' ? (
          <AuthoredIssues workspace={workspace} scopeLabel={scopeLabel} now={now} />
        ) : null}
        {security || authored ? null : (
          <>
            <AttentionBrief
              basis={
                briefRequest === null
                  ? ''
                  : briefBasis(sources, briefEntries(sources, briefRequest, workspace, now).entries)
              }
              now={now}
              present={(key) => sectionOf(key) !== undefined}
              onBrief={brief}
              onReveal={reveal}
            />
            {sources.map((source) => (
              <SourceNotices
                key={`${source.account.host} ${source.account.login}`}
                source={source}
                now={now}
              />
            ))}
            {notice === null ? null : (
              <Notice tone="info">
                <p>{notice}</p>
              </Notice>
            )}
            {undo === null ? null : (
              <div
                role="status"
                className="flex items-center gap-3 rounded-banner bg-hover px-3 py-1.5"
              >
                <p className="min-w-0 flex-1 truncate">
                  {undo.done}: {undo.title}
                </p>
                <Button size="xs" variant="outline" onClick={() => void store().undoTriage()}>
                  Undo
                </Button>
              </div>
            )}
            {view?.status === 'ready' && shownCount === 0 ? (
              <p className="type-description py-6 text-center">
                {neverRead
                  ? refreshing
                    ? 'Reading GitHub…'
                    : 'GitHub hasn’t been read yet.'
                  : searching
                    ? `No ${things} match “${query.trim()}”.`
                    : everyItem === 0
                      ? `No ${things}${unreadIssues ? '; incoming issues haven’t been read yet' : ''}.`
                      : scope.kind === 'workspace'
                        ? `No ${things} in this workspace’s repositories.`
                        : `No ${things} here.`}
              </p>
            ) : null}
            {view?.status === 'ready' && shownCount === 0 && filter === 'issues' && !neverRead ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" onClick={() => store().setIssues('authored')}>
                  Show issues created by me
                </Button>
                <Button
                  ref={manageButton}
                  size="sm"
                  variant="outline"
                  onClick={() => setManaging(true)}
                >
                  Manage sources…
                </Button>
              </div>
            ) : null}
            {SECTIONS.map(({ section, title }) => {
              const entries = groups[section]
              // Dependabot alerts are their own kind, between Needs you and Waiting under All.
              const dependabot =
                section === 'needs-you' && filter === 'all' ? (
                  <DependabotSection only={false} />
                ) : null
              if (entries.length === 0) return <Fragment key={section}>{dependabot}</Fragment>
              const shown = open(section)
              const Chevron = shown ? ChevronDown : ChevronRight
              return (
                <Fragment key={section}>
                  <section aria-label={title}>
                    <h2>
                      <button
                        type="button"
                        aria-expanded={shown}
                        disabled={searching}
                        onClick={() => store().toggleSection(section)}
                        className="type-section-title flex items-center gap-1.5 rounded-component py-1 pr-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <Chevron
                          className="size-4 text-muted-foreground"
                          strokeWidth={1.75}
                          aria-hidden
                        />
                        {title}
                        <SectionCount entries={entries} />
                      </button>
                    </h2>
                    {shown && section === 'uncertain' ? (
                      <p className="type-description mt-1">
                        Their repositories have a field holding the task workflow’s stages that
                        isn’t named as one, or fields that couldn’t all be read. They aren’t
                        counted. Name the workflow field under Manage sources to sort them.
                      </p>
                    ) : null}
                    {shown ? (
                      <ul className="mt-1 border-t border-separator">
                        {entries.map(({ item, account }) => (
                          <AttentionRow
                            key={item.key}
                            account={account}
                            ref={(element) => {
                              if (element) rows.current.set(item.key, element)
                              else rows.current.delete(item.key)
                            }}
                            item={item}
                            quiet={section === 'quiet'}
                            setAside={section === 'set-aside'}
                            selected={selected === item.key}
                            expanded={expanded === item.key}
                            now={now}
                            onSelect={() => store().select(item.key)}
                            onToggle={() =>
                              store().setExpanded(expanded === item.key ? null : item.key)
                            }
                            onTriage={(action) => {
                              // Focus stays in the list: on the row that came back, else the next row,
                              // else the one before, else the list itself.
                              const at = visible.findIndex((entry) => entry.item.key === item.key)
                              const near = visible[at + 1] ?? visible[at - 1]
                              void store().triage(
                                account,
                                item,
                                action,
                                action === 'clear' ? item.key : (near?.item.key ?? null)
                              )
                            }}
                          />
                        ))}
                      </ul>
                    ) : null}
                  </section>
                  {dependabot}
                </Fragment>
              )
            })}
          </>
        )}
      </div>
      <ManageSourcesDialog
        open={managing}
        onOpenChange={setManaging}
        // Back to the button that opened it, or the list when a read took the button away.
        returnFocus={() => (manageButton.current ?? list.current)?.focus()}
        sources={sources}
        workspace={workspace}
      />
    </div>
  )
}
