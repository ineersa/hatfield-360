import { ChevronDown, ChevronRight, EyeOff, Info, RefreshCw, Search, Settings2 } from 'lucide-react'
import { type RefObject, useCallback, useEffect, useRef } from 'react'
import { CopyableCommand } from '@/components/git/CopyableCommand'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { isTerminalLive } from '@/components/terminal/terminal-tab-controllers'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { refreshAttention } from '@/state/dependabot-store'
import {
  attentionRefresh,
  defaultCollapsed,
  type QueueSection,
  showsOrdinaryQueue,
  useAttentionView,
  useGitHubAttentionStore
} from '@/state/github-attention-store'
import { useGitHubBriefStore } from '@/state/github-brief-store'
import { clearLinkedReturn, useGitHubTerminalLinkStore } from '@/state/github-terminal-link-store'
import { matchingLinkedReturn } from '@/state/github-terminal-links'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import {
  counted,
  hiddenRepositoryId,
  type ItemFilter,
  queueGroups,
  type QueueEntry,
  type QueueGroups,
  repositoryIdentity,
  repositoryOf,
  type QueueScope,
  repositoryIdOf,
  shownItems
} from '../../../../shared/github-attention'
import {
  AUTHORED_LIMIT,
  type AttentionSource,
  type AuthoredState
} from '../../../../shared/github-attention-api'
import { briefBasis, briefEntries } from '../../../../shared/github-brief'
import { AttentionBrief, BriefButton } from './AttentionBrief'
import { AttentionRow } from './AttentionRow'
import { AuthoredIssues } from './AuthoredIssues'
import { Notice } from './Notice'
import { keyKeptByControl } from './row-list-keys'
import { DependabotSection, SecurityLink } from './DependabotSection'
import { HiddenFromAttentionDialog, openHiddenFromAttention } from './HiddenFromAttentionDialog'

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
function AuthoredScope({
  scopeLabel,
  triggerRef
}: {
  scopeLabel: string
  triggerRef: RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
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
        ref={triggerRef}
        size="sm"
        aria-label="Repository"
        title={scopeLabel}
        className="max-w-full min-w-0 @sm:max-w-64"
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
 * Issues' two views side by side, with Created by me's state, task and repository filters,
 * Incoming's secondary actions, and on-demand scope/coverage details. Each count is its own view's:
 * neither includes the other's issues.
 */
function IssuesBar({
  incoming,
  scopeLabel,
  rules,
  canManage,
  incomingRef,
  scopeRef,
  hideTasksRef,
  openStateRef,
  closedStateRef
}: {
  /** Null until incoming issues were read for an account. */
  incoming: number | null
  scopeLabel: string
  rules: number
  canManage: boolean
  incomingRef: RefObject<HTMLButtonElement | null>
  scopeRef: RefObject<HTMLButtonElement | null>
  hideTasksRef: RefObject<HTMLButtonElement | null>
  openStateRef: RefObject<HTMLButtonElement | null>
  closedStateRef: RefObject<HTMLButtonElement | null>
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
  const description = mine
    ? `Issues you opened in any repository ${accounts === '' ? 'your account' : accounts} can see, other people’s included, most recently updated first, up to ${AUTHORED_LIMIT}; pull requests aren’t listed. ${scope.kind === 'all' ? 'All repositories.' : `Narrowed to ${scopeLabel}.`} Read from GitHub when shown and kept only while it shows.`
    : 'Opened by others in repositories you track: the newest 20 open issues of each. Your own issues and identified workflow tasks aren’t listed here.'
  const infoLabel = mine ? 'About Created by me' : 'About Incoming issues'
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-separator px-5 py-1.5">
      <ButtonGroup aria-label="Issues" aria-describedby="issues-scope">
        <Button
          ref={incomingRef}
          size="sm"
          variant="outline"
          aria-pressed={!mine}
          onClick={() => store().setIssues('incoming')}
          className={cn(pressed(!mine))}
        >
          Incoming
          {incoming === null ? null : <span className="type-hint tabular-nums">{incoming}</span>}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={mine}
          onClick={() => store().setIssues('authored')}
          className={cn(pressed(mine))}
        >
          Created by me
          {mine && own !== null ? <span className="type-hint tabular-nums">{own}</span> : null}
        </Button>
      </ButtonGroup>
      {mine ? (
        <>
          <ButtonGroup aria-label="Issue state">
            <Button
              ref={openStateRef}
              size="sm"
              variant="outline"
              aria-pressed={authoredState === 'open'}
              onClick={() => store().setAuthoredState('open')}
              className={cn(pressed(authoredState === 'open'))}
            >
              Open
            </Button>
            <Button
              ref={closedStateRef}
              size="sm"
              variant="outline"
              aria-pressed={authoredState === 'closed'}
              onClick={() => store().setAuthoredState('closed')}
              className={cn(pressed(authoredState === 'closed'))}
            >
              Closed
            </Button>
          </ButtonGroup>
          <Button
            ref={hideTasksRef}
            size="sm"
            variant="outline"
            aria-pressed={hideTasks}
            onClick={() => store().setHideTasks(!hideTasks)}
            className={cn(pressed(hideTasks))}
          >
            Hide workflow tasks
          </Button>
          <AuthoredScope scopeLabel={scopeLabel} triggerRef={scopeRef} />
        </>
      ) : null}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {!mine && rules > 0 ? (
          <Button size="xs" variant="ghost" onClick={openHiddenFromAttention}>
            <EyeOff aria-hidden />
            {`Ignored and hidden (${rules})`}
          </Button>
        ) : null}
        {!mine && canManage ? (
          <Button
            size="xs"
            variant="ghost"
            title="Manage repositories"
            onClick={() => store().setManaging(true)}
          >
            <Settings2 aria-hidden />
            <span className="sr-only @lg:not-sr-only">Manage repositories</span>
          </Button>
        ) : null}
        <Popover>
          <PopoverTrigger asChild>
            <Button size="icon-xs" variant="ghost" aria-label={infoLabel} title={infoLabel}>
              <Info aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-80 max-w-[min(20rem,var(--radix-popover-content-available-width))] p-3"
          >
            <div className="flex min-w-0 flex-col gap-1">
              <p className="type-section-title">{mine ? 'Created by me' : 'Incoming issues'}</p>
              <p className="type-description wrap-anywhere">{description}</p>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <p id="issues-scope" className="sr-only">
        {description}
      </p>
    </div>
  )
}

/**
 * A repository scope hidden from Attention (picked before it was hidden, or from Repositories):
 * what that means, and the way back.
 */
function HiddenScope({
  scope,
  sources
}: {
  scope: QueueScope
  sources: readonly AttentionSource[]
}): React.JSX.Element | null {
  const pending = useGitHubAttentionStore((state) => state.pending)
  if (scope.kind !== 'repository') return null
  const host = scope.repository.slice(0, scope.repository.indexOf('/'))
  const name = scope.repository.slice(host.length + 1)
  // One account per host: the one gh confirms there.
  const source = sources.find((each) => each.account.host === host)
  const id = source === undefined ? null : hiddenRepositoryId(source, name)
  if (source === undefined || id === null) return null
  const { account } = source
  const listed = repositoryIdOf(source, name)
  return (
    <Notice tone="info">
      <p>
        {name} is hidden from Attention: its pull requests and issues don’t show or count here.
        Hiding it changes nothing in what is tracked; Security and Repositories show it as before.
      </p>
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={pending}
        onClick={() =>
          void useGitHubAttentionStore.getState().changeVisibility(
            { account, change: 'show', id },
            {
              title: name,
              done: 'Shown in Attention',
              // Hidden again only as it is listed now, under the same id.
              undo:
                listed?.id === id
                  ? { account, change: 'hide', repository: listed.repository, id }
                  : null,
              focusAfter: { key: null },
              report: 'queue'
            }
          )
        }
      >
        Show in Attention
      </Button>
    </Notice>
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
  const selected = useGitHubAttentionStore((state) => state.selected)
  const expanded = useGitHubAttentionStore((state) => state.expanded)
  const collapsed = useGitHubAttentionStore((state) => state.collapsed)
  const undo = useGitHubAttentionStore((state) => state.undo)
  const notice = useGitHubAttentionStore((state) => state.notice)
  const pending = useGitHubAttentionStore((state) => state.pending)
  const focus = useGitHubAttentionStore((state) => state.focus)
  const now = useGitHubAttentionStore((state) => state.now)
  const links = useGitHubTerminalLinkStore((state) => state.links)
  const returnExpanded = useGitHubTerminalLinkStore((state) => state.returnExpanded)
  const store = useGitHubAttentionStore.getState
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const list = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const incomingButton = useRef<HTMLButtonElement>(null)
  const scopeTrigger = useRef<HTMLButtonElement>(null)
  const hideTasksButton = useRef<HTMLButtonElement>(null)
  const openStateButton = useRef<HTMLButtonElement>(null)
  const closedStateButton = useRef<HTMLButtonElement>(null)
  const focusSearch = useCallback(() => {
    searchInput.current?.focus()
  }, [])
  const focusIncoming = useCallback(() => {
    incomingButton.current?.focus()
  }, [])
  const focusScope = useCallback(() => {
    scopeTrigger.current?.focus()
  }, [])
  const focusHideTasks = useCallback(() => {
    hideTasksButton.current?.focus()
  }, [])
  const focusAuthoredState = useCallback((next: AuthoredState) => {
    ;(next === 'open' ? openStateButton : closedStateButton).current?.focus()
  }, [])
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
  // A scope with nothing but Quiet items shows them at once, unless the user closed Quiet.
  const onlyQuiet =
    groups.quiet.length > 0 &&
    groups['needs-you'].length === 0 &&
    groups.waiting.length === 0 &&
    groups.uncertain.length === 0
  const open = (section: QueueSection): boolean =>
    searching ||
    !(collapsed[section] ?? (section === 'quiet' ? !onlyQuiet : defaultCollapsed[section]))
  // The rows on screen, in order, for the arrow keys.
  const visible: QueueEntry[] = SECTIONS.flatMap(({ section }) =>
    open(section) ? groups[section] : []
  )
  const shownCount = SECTIONS.reduce((sum, { section }) => sum + groups[section].length, 0)
  const ofFilter = (items: readonly { kind: string }[]): number =>
    items.filter((item) => filter === 'all' || (filter === 'issues') === (item.kind === 'issue'))
      .length
  const everyItem = sources.reduce((sum, source) => sum + ofFilter(shownItems(source)), 0)
  const unreadableRules = sources.some((source) => source.visibility.status !== 'ready')
  const rules = sources.reduce(
    (sum, { visibility }) =>
      sum +
      (visibility.status === 'ready' ? visibility.ignored.length + visibility.hidden.length : 0),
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

  // Returning from Open linked terminal re-expands that row once and scrolls it into view without
  // stealing focus, only if the same confirmed account still lists it visibly and its link is live.
  useEffect(() => {
    if (returnExpanded === null || view === null) return
    if (!showsOrdinaryQueue(store()) || expanded !== null) {
      clearLinkedReturn()
      return
    }
    const key = isTerminalLive(returnExpanded.terminalId)
      ? matchingLinkedReturn(returnExpanded, view, links, visible, currentTerminalGeneration())
      : null
    clearLinkedReturn()
    if (key !== null) {
      store().setExpanded(key)
      rows.current.get(key)?.scrollIntoView({ block: 'nearest' })
    }
  }, [returnExpanded, view, expanded, links, visible, store])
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
  const briefPhase = useGitHubBriefStore((state) => state.phase)
  const briefRequest = useGitHubBriefStore((state) => state.request)
  const briefApplicable =
    view?.status === 'ready' &&
    !security &&
    !authored &&
    (filter !== 'issues' || groups['needs-you'].length > 0)
  const showBrief =
    briefApplicable ||
    (view?.status === 'ready' && !security && !authored && briefPhase.kind !== 'closed')
  const emptyIssues = view?.status === 'ready' && shownCount === 0 && filter === 'issues'
  const undoInlineWithEmpty = emptyIssues && !neverRead
  const undoBar =
    undo === null ? null : (
      <div
        role="status"
        className="flex w-fit max-w-full min-w-0 items-center gap-2.5 rounded-banner border border-separator bg-hover px-3 py-1.5"
      >
        <p className="min-w-0 max-w-md flex-1 truncate">
          <span className="text-muted-foreground">{undo.done}:</span> {undo.title}
        </p>
        <Button
          size="xs"
          variant="outline"
          disabled={pending}
          onClick={() => void store().undoTriage()}
        >
          Undo
        </Button>
      </div>
    )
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
            {showBrief ? <BriefButton onBrief={brief} /> : null}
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
              ref={searchInput}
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
          rules={rules}
          canManage={view?.status === 'ready'}
          incomingRef={incomingButton}
          scopeRef={scopeTrigger}
          hideTasksRef={hideTasksButton}
          openStateRef={openStateButton}
          closedStateRef={closedStateButton}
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
        {security ? <DependabotSection /> : null}
        {authored && view?.status === 'ready' ? (
          <AuthoredIssues
            workspace={workspace}
            scopeLabel={scopeLabel}
            now={now}
            onFocusSearch={focusSearch}
            onFocusScope={focusScope}
            onFocusHideTasks={focusHideTasks}
            onFocusState={focusAuthoredState}
          />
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
              onCloseFocus={briefApplicable ? undefined : focusSearch}
            />
            {sources.map((source) => (
              <SourceNotices
                key={`${source.account.host} ${source.account.login}`}
                source={source}
                now={now}
              />
            ))}
            {unreadableRules ? (
              <Notice tone="warning">
                <p>
                  The saved list of ignored items and hidden repositories can’t be read, so
                  everything shows, nothing can be ignored or hidden, and Brief me sends nothing. It
                  is github-attention-visibility.json in the app’s data folder.
                </p>
              </Notice>
            ) : null}
            <HiddenScope scope={scope} sources={sources} />
            {notice === null ? null : (
              <Notice tone="info">
                <p>{notice}</p>
              </Notice>
            )}
            {pending ? (
              <p role="status" className="type-hint flex items-center gap-1.5">
                <Spinner className="size-3.5" aria-hidden /> Checking the gh account…
              </p>
            ) : null}
            {undoInlineWithEmpty ? null : undoBar}
            {view?.status === 'ready' && shownCount === 0 ? (
              filter === 'issues' ? (
                <div className="mx-auto flex w-full max-w-md min-w-0 flex-col items-center gap-2.5 py-8 text-center">
                  <p className="type-description max-w-full wrap-anywhere">
                    {neverRead
                      ? refreshing
                        ? 'Reading GitHub…'
                        : 'GitHub hasn’t been read yet.'
                      : searching
                        ? 'No incoming issues match your search.'
                        : everyItem === 0
                          ? `No incoming issues${unreadIssues ? '; incoming issues haven’t been read yet' : ''}.`
                          : scope.kind === 'workspace'
                            ? 'No incoming issues in this workspace’s repositories.'
                            : `No incoming issues in ${scopeLabel}.`}
                  </p>
                  {!neverRead && searching ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        store().setQuery('')
                        focusSearch()
                      }}
                    >
                      Clear search
                    </Button>
                  ) : !neverRead && everyItem > 0 && scope.kind !== 'all' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        store().setScope({ kind: 'all' })
                        focusIncoming()
                      }}
                    >
                      Show all tracked
                    </Button>
                  ) : null}
                  {undoInlineWithEmpty ? undoBar : null}
                  {/* Never counted: a count here would tell what a search or scope matches among them. */}
                  {rules > 0 && !neverRead && undo === null ? (
                    <p className="type-hint max-w-full wrap-anywhere">
                      Ignored items and hidden repositories aren’t shown.
                    </p>
                  ) : null}
                </div>
              ) : (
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
                  {/* Never counted: a count here would tell what a search or scope matches among them. */}
                  {rules > 0 && !neverRead
                    ? ' Ignored items and hidden repositories don’t show here.'
                    : ''}
                </p>
              )
            ) : null}
            {/* Dependabot alerts are kept out of the queue: under All, one line leads to Security. */}
            {filter === 'all' ? <SecurityLink /> : null}
            {SECTIONS.map(({ section, title }) => {
              const entries = groups[section]
              if (entries.length === 0) return null
              const shown = open(section)
              const Chevron = shown ? ChevronDown : ChevronRight
              return (
                <section key={section} aria-label={title}>
                  <h2>
                    <button
                      type="button"
                      aria-expanded={shown}
                      disabled={searching}
                      onClick={() => store().toggleSection(section, shown)}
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
                      Their repositories have a field holding the task workflow’s stages that isn’t
                      named as one, or fields that couldn’t all be read. They aren’t counted. They
                      are sorted once a workspace project’s settings, or the repository’s project in
                      Tasks, name its workflow field.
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
                          pending={pending}
                          onIgnore={() => {
                            const { id } = item
                            if (id === null) return
                            const at = visible.findIndex((entry) => entry.item.key === item.key)
                            const near = visible[at + 1] ?? visible[at - 1]
                            void store().changeVisibility(
                              { account, change: 'ignore', key: item.key, id },
                              {
                                title: item.title,
                                done: 'Ignored',
                                undo: { account, change: 'restore', id },
                                focusAfter: { key: near?.item.key ?? null },
                                report: 'queue'
                              }
                            )
                          }}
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
              )
            })}
            {rules > 0 && filter !== 'issues' ? (
              <Button
                size="xs"
                variant="ghost"
                className="self-start"
                onClick={openHiddenFromAttention}
              >
                {`Ignored and hidden (${rules})…`}
              </Button>
            ) : null}
          </>
        )}
      </div>
      <HiddenFromAttentionDialog sources={sources} returnFocus={() => list.current?.focus()} />
    </div>
  )
}
