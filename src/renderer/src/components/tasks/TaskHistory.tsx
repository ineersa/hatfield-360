import { useEffect, useMemo, useState } from 'react'
import { CircleCheck, GitPullRequest, History, Lock, RotateCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import type { BoardRepository } from '@/state/task-board-sync'
import { historyDetailsKey, useTaskHistoryStore } from '@/state/task-history-store'
import {
  HISTORY_QUERY_MAX,
  type HistoryListing,
  historyMatcher,
  type HistoryStream
} from '../../../../shared/task-history-api'
import { coverageText, historyCoverage, historyDay, historyGaps } from './history-coverage'
import { TaskBodyView } from './TaskBody'
import { TaskDetailsDialog } from './TaskDetailsDialog'
import { RECOVERY } from './task-source-recovery'
import { TasksViewSwitch } from './TasksViewSwitch'
import { inTaskScope, type BoardTask, type TaskScope } from './visible-tasks'

/** The repositories in scope the board shows listed, each under the confirmation it shows. */
const historyListings = (
  repositories: readonly BoardRepository[],
  scope: TaskScope
): HistoryListing[] =>
  repositories.flatMap((repository) =>
    repository.status === 'listed' && inTaskScope(repository, scope)
      ? [{ id: repository.id, confirmation: repository.confirmation }]
      : []
  )

/**
 * What History is read for: the board's scope, and each repository in it under the confirmation
 * (folder, settings, pin, account and field) the board shows. Any change starts History over.
 */
function historyIdentity(key: string, scope: TaskScope, listings: readonly HistoryListing[]) {
  const confirmed = listings.map((listing) => `${listing.id}\t${listing.confirmation}`)
  return [key, JSON.stringify(scope), ...confirmed.toSorted()].join('\n')
}

/** A History row's issue body, read when shown, only while the session still shows the row. */
function HistoryBody({ entry }: { entry: BoardTask }): React.JSX.Element {
  const key = useTaskHistoryStore((state) =>
    state.session === null ? null : historyDetailsKey(state.session, entry.repository, entry.task)
  )
  const details = useTaskHistoryStore((state) => (key === null ? undefined : state.details[key]))
  const readDetails = useTaskHistoryStore((state) => state.readDetails)
  const missing = key !== null && details === undefined
  // Read once, when not held: a failure waits for Try again.
  useEffect(() => {
    if (missing) readDetails(entry.repository, entry.task)
  }, [missing, entry.repository, entry.task, readDetails])
  return (
    <TaskBodyView details={details} retry={() => readDetails(entry.repository, entry.task, true)} />
  )
}

const WEEK = 7 * 24 * 60 * 60_000

const NO_ROWS: BoardTask[] = []

/** An update time as the list shows it: recent ones by age, older ones by day. */
function updatedText(iso: string, now: number): string {
  const at = Date.parse(iso)
  return now - at < WEEK ? agoText(at, now) : historyDay(iso, now)
}

const monthOf = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })

function HistoryRowButton({
  entry,
  project,
  now,
  onOpen
}: {
  entry: BoardTask
  /** The project's name, when the scope holds more than one. */
  project: string | null
  now: number
  onOpen: (key: string) => void
}): React.JSX.Element {
  const { task } = entry
  const [pullRequest] = task.pullRequests
  const updated = new Date(task.updatedAt).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short'
  })
  return (
    <li>
      <button
        type="button"
        data-task-key={entry.key}
        aria-label={`${task.title}, ${project === null ? '' : `${project} `}#${task.number}, updated ${updated}`}
        onClick={() => onOpen(entry.key)}
        className="flex h-list-row w-full items-center gap-3 rounded-component px-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <CircleCheck className="size-4 shrink-0 text-icon-green" aria-hidden />
        <span className="type-hint w-14 shrink-0 text-right tabular-nums">#{task.number}</span>
        <span className="type-body min-w-0 flex-1 truncate">{task.title}</span>
        {project === null ? null : (
          <span className="type-hint max-w-40 shrink-0 truncate">{project}</span>
        )}
        {pullRequest === undefined ? null : (
          <span className="type-hint flex shrink-0 items-center gap-1 text-link">
            <GitPullRequest className="size-3.5" aria-hidden />#{pullRequest.number}
          </span>
        )}
        <span
          className="type-hint w-24 shrink-0 text-right tabular-nums"
          title={`Updated ${updated}`}
        >
          {updatedText(task.updatedAt, now)}
        </span>
      </button>
    </li>
  )
}

/** Where a repository stopped being read: rows older than this may be missing some of its tasks. */
function GapRow({
  stream,
  busy,
  onRetry
}: {
  stream: HistoryStream
  busy: boolean
  onRetry: () => void
}): React.JSX.Element {
  return (
    <li className="type-hint flex min-h-list-row items-center gap-2 px-2 text-warning">
      <span className="min-w-0 flex-1">
        {stream.name}{' '}
        {stream.readThrough === null
          ? 'couldn’t be read'
          : `not read past ${historyDay(stream.readThrough)}`}
        {stream.problem === null ? '' : `: ${stream.problem.message}`}
      </span>
      <Button variant="link" className="h-auto p-0" disabled={busy} onClick={onRetry}>
        Retry
      </Button>
    </li>
  )
}

/** A repository in scope the board couldn't confirm: History read none of it, and says why. */
function UnreadRow({
  repository,
  onRefresh
}: {
  repository: Extract<BoardRepository, { status: 'problem' }>
  onRefresh: () => void
}): React.JSX.Element {
  return (
    <li className="type-hint flex min-h-list-row items-center gap-2 px-2 text-warning">
      <span className="min-w-0 flex-1">
        {repository.name} couldn’t be read: {repository.message} {RECOVERY[repository.problem]}
      </span>
      <Button variant="link" className="h-auto p-0" onClick={onRefresh}>
        Refresh
      </Button>
    </li>
  )
}

const historyBody = (entry: BoardTask): React.JSX.Element => (
  <HistoryBody key={entry.key} entry={entry} />
)

/** Completed tasks of the board's scope, newest updated first, read on demand: the History view. */
export function TaskHistory({
  boardKey,
  scope,
  scopeLabel,
  repositories,
  verified,
  boardError,
  refreshBoard
}: {
  /** The board's scope key (taskScopeKey); null before one is settled. */
  boardKey: string | null
  scope: TaskScope
  scopeLabel: string
  /** The board's repositories, confirmed for the signed-in account. */
  repositories: readonly BoardRepository[]
  verified: boolean
  /** Why the board's read failed: History reads only what the board confirmed. */
  boardError: string | null
  refreshBoard: () => void
}): React.JSX.Element {
  const state = useTaskHistoryStore()
  const { open, older, retry, cancel, setQuery, rows, streams, reading, query, trimmed } = state
  // Repositories in scope the board couldn't confirm: never read, so never complete.
  const unconfirmed = useMemo(
    () =>
      repositories.flatMap((repository) =>
        repository.status === 'problem' && inTaskScope(repository, scope) ? [repository] : []
      ),
    [repositories, scope]
  )
  const listings = useMemo(() => historyListings(repositories, scope), [repositories, scope])
  const identity = useMemo(
    () => (boardKey === null || !verified ? null : historyIdentity(boardKey, scope, listings)),
    [boardKey, verified, scope, listings]
  )
  const forget = useTaskHistoryStore((each) => each.forget)
  useEffect(() => {
    const held = useTaskHistoryStore.getState().identity
    // Unconfirmed accounts or another scope: what History read goes, search and all.
    if (identity === null) {
      if (held !== null) forget()
    } else if (identity !== held) open(identity, scope, listings)
  }, [identity, scope, listings, open, forget])
  const current = identity !== null && state.identity === identity

  const [selected, setSelected] = useState<string | null>(null)
  const [opener, setOpener] = useState<string | null>(null)
  // A reader open on rows History has let go doesn't come back with rows read anew.
  const [readFor, setReadFor] = useState(state.session)
  if (readFor !== state.session) {
    setReadFor(state.session)
    setSelected(null)
  }
  // Ages are read against a clock that moves each minute while History shows.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const byId = useMemo(
    () => new Map(repositories.map((repository) => [repository.id, repository])),
    [repositories]
  )
  const names = useMemo(
    () => new Map(streams.map((stream) => [stream.repository, [stream.name, ...stream.projects]])),
    [streams]
  )
  const matches = useMemo(() => historyMatcher(query), [query])
  const shown = current ? rows : NO_ROWS
  const visible = useMemo(
    () =>
      matches === null
        ? shown
        : shown.filter((row) => matches(row.task, names.get(row.repository) ?? [])),
    [shown, matches, names]
  )
  // A row whose body was read shows its summary in the reader.
  const details = state.details
  const session = state.session
  const withExcerpts = useMemo(
    () =>
      session === null
        ? visible
        : visible.map((row) => {
            const read = details[historyDetailsKey(session, row.repository, row.task)]
            return read?.status === 'read'
              ? { ...row, task: { ...row.task, excerpt: read.excerpt } }
              : row
          }),
    [visible, details, session]
  )
  const coverage = historyCoverage(current ? streams : [], shown.length, current ? trimmed : null, {
    pending: current ? state.pending : 0,
    above: current ? state.above : 0,
    unread: unconfirmed.length
  })
  const failed = current ? streams.filter((stream) => stream.state === 'failed') : []
  const several = streams.length + unconfirmed.length > 1
  const busy = reading !== null

  // Rows by month. Repositories never read come first; each other failed one's gap goes where its
  // reading stopped.
  const items: React.ReactNode[] = unconfirmed.map((repository) => (
    <UnreadRow key={`unread-${repository.id}`} repository={repository} onRefresh={refreshBoard} />
  ))
  let month: string | null = null
  const { unread: neverRead, dated: gaps } = historyGaps(failed)
  const gap = (stream: HistoryStream): React.ReactNode => (
    <GapRow
      key={`gap-${stream.repository}`}
      stream={stream}
      busy={busy}
      onRetry={() => retry(stream.repository)}
    />
  )
  items.push(...neverRead.map(gap))
  for (const entry of visible) {
    for (
      let next = gaps[0];
      next !== undefined && Date.parse(entry.task.updatedAt) < Date.parse(next.readThrough);
      next = gaps[0]
    ) {
      items.push(gap(next))
      gaps.shift()
    }
    const entryMonth = monthOf(entry.task.updatedAt)
    if (entryMonth !== month) {
      month = entryMonth
      items.push(
        <li key={`month-${entryMonth}`} className="type-group-label px-2 pt-3 pb-1">
          {entryMonth}
        </li>
      )
    }
    const project = several ? (byId.get(entry.repository)?.name ?? null) : null
    items.push(
      <HistoryRowButton
        key={entry.key}
        entry={entry}
        project={project}
        now={now}
        onOpen={(key) => {
          setOpener(key)
          setSelected(key)
        }}
      />
    )
  }
  items.push(...gaps.map(gap))

  const searching = query.trim() !== ''
  let body: React.ReactNode
  if (identity === null && boardError !== null)
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="type-description">
          {boardError} Completed tasks are read once the board confirms the account.
        </p>
        <Button variant="outline" onClick={refreshBoard}>
          Try again
        </Button>
      </div>
    )
  // Nothing shows for a scope until its first read answered.
  else if ((!current && state.error === null) || reading === 'open')
    body = (
      <div className="flex flex-1 items-center justify-center gap-2 p-8">
        <Spinner aria-hidden />
        <span className="type-description">Reading completed tasks…</span>
      </div>
    )
  else if (state.error !== null && rows.length === 0)
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="type-description">{state.error}</p>
        {identity === null ? null : (
          <Button variant="outline" onClick={() => open(identity, scope, listings)}>
            Try again
          </Button>
        )}
      </div>
    )
  else if (streams.length === 0 && unconfirmed.length === 0)
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <History
          className="size-empty-state-icon text-muted-foreground"
          strokeWidth={1.5}
          aria-hidden
        />
        <p className="type-section-title">No project in this scope has a task workflow</p>
      </div>
    )
  else
    body = (
      <div className="flex flex-col px-6 pb-6">
        {trimmed === null && state.above === 0 ? null : (
          <p className="type-hint flex items-center gap-2 px-2 pb-2">
            Newer completed tasks aren’t shown, to keep History light.
            <Button
              variant="link"
              className="h-auto p-0"
              disabled={identity === null}
              onClick={() => (identity === null ? undefined : open(identity, scope, listings))}
            >
              Back to newest
            </Button>
          </p>
        )}
        {items.length === 0 ? null : (
          <ol aria-label="Completed tasks, newest updated first" className="flex flex-col">
            {items}
          </ol>
        )}
        <div className="flex flex-wrap items-center gap-3 px-2 pt-3">
          {busy ? (
            <>
              <Spinner aria-hidden />
              <span className="type-hint">Reading older completed tasks…</span>
              <Button variant="ghost" size="sm" onClick={cancel}>
                Cancel
              </Button>
            </>
          ) : coverage.more ? (
            <Button variant="outline" size="sm" onClick={older}>
              {searching ? 'Search older' : 'Show older'}
            </Button>
          ) : null}
          {busy || streams.every((stream) => stream.changed === 0) ? null : (
            <span className="type-hint">
              Some tasks changed while History read them: Refresh shows them in place.
            </span>
          )}
        </div>
      </div>
    )

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-6 pt-5 pb-3">
        <h1 className="type-display">Tasks</h1>
        <TasksViewSwitch />
        <span className="type-description border-l border-separator pl-4">{scopeLabel}</span>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="icon"
          aria-label="Read completed tasks again from the newest"
          disabled={busy || identity === null}
          onClick={() => (identity === null ? undefined : open(identity, scope, listings))}
        >
          {reading === 'open' ? <Spinner aria-hidden /> : <RotateCw aria-hidden />}
        </Button>
        <span className="type-hint flex items-center gap-1" title="Nothing here changes GitHub">
          <Lock className="size-3.5" aria-hidden />
          Read-only
        </span>
      </header>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 pb-3">
        <span className="type-body mr-2 tabular-nums" aria-live="polite">
          {current && (streams.length > 0 || unconfirmed.length > 0)
            ? coverageText(coverage, query, visible.length, now)
            : null}
        </span>
        <span className="flex-1" />
        <label className="flex h-control w-72 max-w-full items-center gap-2 rounded-component border border-input-border bg-input px-2 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            aria-label={`Search completed tasks in ${scopeLabel}`}
            placeholder="Search completed: title, #number, project"
            maxLength={HISTORY_QUERY_MAX}
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query !== '') {
                event.stopPropagation()
                setQuery('')
              }
              // Enter goes further back, as Search older does.
              if (event.key === 'Enter' && searching && coverage.more && !busy) older()
            }}
            className={cn(
              'type-body min-w-0 flex-1 bg-transparent text-input-foreground outline-none placeholder:text-muted-foreground'
            )}
          />
        </label>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{body}</div>
      <TaskDetailsDialog
        tasks={withExcerpts}
        selected={selected}
        opener={opener}
        repositories={byId}
        onSelect={setSelected}
        onClose={() => setSelected(null)}
        body={historyBody}
        closeLabel="Back to History"
      />
    </div>
  )
}
