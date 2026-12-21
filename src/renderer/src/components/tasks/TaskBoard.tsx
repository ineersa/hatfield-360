import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  History,
  Lock,
  RotateCw,
  Rows3,
  Search,
  SquareKanban,
  TriangleAlert
} from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { ageText } from '@/lib/elapsed-time'
import {
  type BoardRepository,
  type BoardSelection,
  selectionHolds,
  selectionOf,
  withReadExcerpts
} from '@/state/task-board-sync'
import { WelcomeScreen } from '@/components/workspace/WelcomeScreen'
import { useTaskBoardStore, useTaskScopeKey } from '@/state/task-board-store'
import { useTaskHistoryStore } from '@/state/task-history-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { ACTIVE_STAGES, type WorkflowStage } from '../../../../shared/task-board-api'
import { useLinkedTaskReveal } from './linked-task-reveal'
import { TaskCard } from './TaskCard'
import { TaskDetailsDialog } from './TaskDetailsDialog'
import { TaskHistory } from './TaskHistory'
import { TaskProjectMark } from './TaskProjectMark'
import { TasksViewSwitch } from './TasksViewSwitch'
import { TASK_STAGES } from './task-stages'
import { RECOVERY } from './task-source-recovery'
import {
  type BoardTask,
  inTaskScope,
  shownStages,
  stageTasks,
  type TaskScope,
  visibleTasks
} from './visible-tasks'

function StageHeading({
  stage,
  count,
  total,
  id
}: {
  stage: WorkflowStage
  count: number
  /** How many the stage holds on GitHub, when more than are read. */
  total: number | null
  id?: string
}): React.JSX.Element {
  const { Icon, glyph, label, tint } = TASK_STAGES[stage]
  return (
    <div className="flex items-center gap-2 px-1">
      <Icon className={cn('size-4 shrink-0', glyph)} strokeWidth={2} aria-hidden />
      <h3 id={id} className="type-section-title flex-1 truncate">
        {label}
      </h3>
      <span
        className={cn('type-hint rounded-full px-1.5 text-foreground tabular-nums', tint)}
        title={total === null ? undefined : `${total - count} more in this stage aren’t shown`}
      >
        {total === null ? count : `${count} of ${total}`}
      </span>
    </div>
  )
}

/** How many tasks of the stage the repositories in view hold on GitHub, and how many were read. */
function stageTotals(
  repositories: readonly BoardRepository[],
  scope: TaskScope,
  stage: WorkflowStage
): { read: number; total: number; reading: boolean } {
  let read = 0
  let total = 0
  let reading = false
  for (const repository of repositories) {
    if (repository.status !== 'listed' || !inTaskScope(repository, scope)) continue
    const tasks = repository.stages[stage]
    reading ||= !tasks.read
    read += tasks.tasks.length
    total += tasks.total
  }
  return { read, total, reading }
}

/** The stages where a repository's read left issues out: moved since, or not in a form to show. */
function droppedStages(
  repository: Extract<BoardRepository, { status: 'listed' }>,
  stages: readonly WorkflowStage[]
): string[] {
  return stages.flatMap((stage) => {
    const { dropped } = repository.stages[stage]
    return dropped > 0 ? [`${TASK_STAGES[stage].label}: ${dropped}`] : []
  })
}

/**
 * Below a stage's cards: Done while it is read, and how many of the stage's issues the board shows
 * when GitHub holds more; search looks through those only.
 */
function StageFooter({
  totals,
  searching,
  loading,
  history
}: {
  totals: { read: number; total: number; reading: boolean }
  searching: boolean
  /** A board read is under way. */
  loading: boolean
  /** Done's way to every completed task of its scope, in History. */
  history?: { label: string; open: () => void }
}): React.JSX.Element | null {
  const counts = <StageCounts totals={totals} searching={searching} loading={loading} />
  if (history === undefined || totals.reading) return counts
  return (
    <div className="flex flex-col items-start gap-1">
      {counts}
      <Button
        variant="link"
        size="sm"
        className="h-auto px-1 pb-1"
        aria-label={history.label}
        onClick={history.open}
      >
        <History aria-hidden />
        All completed in History
      </Button>
    </div>
  )
}

function StageCounts({
  totals,
  searching,
  loading
}: {
  totals: { read: number; total: number; reading: boolean }
  searching: boolean
  loading: boolean
}): React.JSX.Element | null {
  if (totals.reading)
    return loading ? (
      <p className="type-hint flex items-center gap-2 px-1 pb-1" role="status">
        <Spinner aria-hidden />
        Reading recent tasks…
      </p>
    ) : (
      <p className="type-hint px-1 pb-1">Recent tasks weren’t read. Refresh to read them.</p>
    )
  if (totals.total <= totals.read) return null
  return (
    <p className="type-hint px-1 pb-1 tabular-nums">
      {searching ? 'Searched' : 'Showing'} {totals.read} of {totals.total}
    </p>
  )
}

function Notices({
  repositories,
  stages,
  error,
  refresh
}: {
  /** The repositories in scope. */
  repositories: readonly BoardRepository[]
  stages: readonly WorkflowStage[]
  error: string | null
  refresh: () => void
}): React.JSX.Element | null {
  const notices = [
    ...(error === null
      ? []
      : [{ key: 'error', title: 'Tasks couldn’t be read', text: error, retry: true }]),
    ...repositories.flatMap((repository) => {
      if (repository.status === 'problem')
        return [
          {
            key: repository.id,
            title: `${repository.name}: ${repository.message}`,
            text: RECOVERY[repository.problem],
            retry: repository.problem === 'unavailable' || repository.problem === 'failed'
          }
        ]
      const dropped = droppedStages(repository, stages)
      return [
        ...(repository.stale === undefined
          ? []
          : [
              {
                key: `${repository.id}-stale`,
                title: `${repository.name}: showing tasks read ${repository.readAt === null ? 'earlier' : ageText(repository.readAt)}`,
                text: repository.stale,
                retry: true
              }
            ]),
        ...(dropped.length === 0
          ? []
          : [
              {
                key: `${repository.id}-dropped`,
                title: `${repository.name}: some tasks read aren’t shown`,
                text: `${dropped.join('; ')}: changed since they were listed, or not in a form to show. Refresh to read them again.`,
                retry: true
              }
            ]),
        ...(repository.otherOptions.length === 0
          ? []
          : [
              {
                key: `${repository.id}-other`,
                title: `${repository.name}: some issues aren’t shown`,
                text: `${repository.field} values ${repository.otherOptions.join(', ')} are no workflow stage.`,
                retry: false
              }
            ])
      ]
    })
  ]
  if (notices.length === 0) return null
  return (
    <div className="flex flex-col gap-2 px-6 pb-3">
      {notices.map((notice) => (
        <Alert key={notice.key} className="bg-warning-background">
          <TriangleAlert aria-hidden />
          <AlertTitle className="line-clamp-2">{notice.title}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-x-3">
            {notice.text}
            {notice.retry ? (
              <Button variant="link" className="h-auto p-0" onClick={refresh}>
                Refresh
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ))}
    </div>
  )
}

function EmptyState({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <SquareKanban
        className="size-empty-state-icon text-muted-foreground"
        strokeWidth={1.5}
        aria-hidden
      />
      <p className="type-section-title">{title}</p>
      {children}
    </div>
  )
}

/** Columns that fit the board's width: below a comfortable width each, stages wrap instead of scrolling away. */
const COLUMNS = 'grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3'

/** The workspace's tasks by stage, read-only: the Tasks view's main area. */
export function TaskBoard(): React.JSX.Element {
  const key = useTaskScopeKey()
  const state = useTaskBoardStore()
  const { open, follow, close, refresh, query, hideDone, groupByProject } = state
  const workspaceEmpty = useWorkspaceStore((each) => each.workspace?.folders.length === 0)
  // With no workspace folders, the projects added to Tasks are all there is to show.
  const stored = state.scope
  const scope: TaskScope = useMemo(
    () => (workspaceEmpty && stored.kind === 'workspace' ? { kind: 'all' } : stored),
    [workspaceEmpty, stored]
  )
  // Tasks show once the signed-in account has been confirmed since the view opened, for this scope.
  const verified = state.verified && state.key === key
  // A task whose details were read shows their summary.
  const repositories = useMemo(
    () => (verified ? withReadExcerpts(state.repositories, state.details) : []),
    [verified, state.repositories, state.details]
  )
  // Re-renders the "Updated" time now and then while the board shows.
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (key === null) follow(null)
    else open(key)
  }, [key, open, follow])
  useEffect(() => close, [close])
  const view = useTaskHistoryStore((each) => each.view)
  const setView = useTaskHistoryStore((each) => each.setView)
  // History's reads go with the view: they are read again when it opens again.
  const forgetHistory = useTaskHistoryStore((each) => each.forget)
  useEffect(() => forgetHistory, [forgetHistory])

  const byId = useMemo(
    () => new Map(repositories.map((repository) => [repository.id, repository])),
    [repositories]
  )
  const visible = useMemo(
    () => visibleTasks(repositories, { scope, query, hideDone }),
    [repositories, scope, query, hideDone]
  )
  const stages = shownStages(hideDone)
  // Previous and next follow the board as it is laid out.
  const ordered: BoardTask[] = groupByProject
    ? visible.flatMap((each) => stages.flatMap((stage) => each.stages.get(stage) ?? []))
    : stages.flatMap((stage) => stageTasks(visible, stage))
  const scoped = scope.kind === 'repository' ? byId.get(scope.id) : undefined
  const inScope = repositories.filter((each) => inTaskScope(each, scope))
  const listed = inScope.flatMap((each) => (each.status === 'listed' ? [each] : []))
  // Search and counts cover the tasks read: with more on GitHub, they say so.
  const partial = listed.some((each) =>
    stages.some((stage) => each.stages[stage].total > each.stages[stage].tasks.length)
  )
  const activeCount = ordered.filter((entry) => entry.task.stage !== 'DONE').length
  const doneCount = ordered.length - activeCount
  const searching = query.trim() !== ''
  const fresh = listed.flatMap((each) =>
    each.stale === undefined && each.readAt !== null ? [each.readAt] : []
  )
  // The oldest: a fresh repository doesn't hide an older one's age.
  const syncedAt = fresh.length === 0 ? null : Math.min(...fresh)

  // The task open in the details, bound to the confirmation its repository was listed under.
  const [selection, setSelection] = useState<BoardSelection | null>(null)
  // Once its repository is listed under another account, field or settings, or not at all, it
  // closes for good: it never follows the task into a read under another confirmation.
  if (selection !== null && !selectionHolds(selection, repositories)) setSelection(null)
  const selected = selection === null ? null : selection.key
  const select = (task: string): void => {
    const entry = ordered.find((each) => each.key === task)
    setSelection(selectionOf(entry === undefined ? undefined : byId.get(entry.repository), task))
  }
  // The card the details were opened from gets the focus back when they close.
  const [opener, setOpener] = useState<string | null>(null)
  const openTask = (task: string): void => {
    setOpener(task)
    select(task)
  }
  // Open Linked Task from a terminal: the task opens once this board's own read confirms it,
  // selected by the repository that read listed it under.
  useLinkedTaskReveal(verified, repositories, scope, (repository, task) => {
    setOpener(task)
    setSelection(selectionOf(repository, task))
  })
  const scopeLabel = scoped?.name ?? (scope.kind === 'all' ? 'All projects' : 'Current workspace')

  const warmConfirming =
    !verified && state.error === null && state.key === key && state.repositories.length > 0

  let content: React.ReactNode
  if (workspaceEmpty && verified && repositories.length === 0) return <WelcomeScreen />
  if (view === 'history')
    return (
      <TaskHistory
        boardKey={state.key === key ? key : null}
        scope={scope}
        scopeLabel={scopeLabel}
        repositories={repositories}
        verified={verified}
        boardError={state.error}
        refreshBoard={refresh}
      />
    )
  // Reopening a cached scope keeps the stage columns steady while the account is reconfirmed,
  // using only static stage names and anonymous placeholders so no prior account data can show.
  if (warmConfirming)
    content = (
      <div
        role="status"
        aria-label="Confirming account for Tasks"
        className={cn(COLUMNS, 'items-start px-6 pb-6')}
      >
        {stages.map((stage) => {
          const { Icon, glyph, label, surface } = TASK_STAGES[stage]
          return (
            <section
              key={stage}
              aria-label={label}
              className={cn('flex flex-col gap-2 rounded-island p-2', surface)}
            >
              <div className="flex items-center gap-2 px-1">
                <Icon className={cn('size-4 shrink-0', glyph)} strokeWidth={2} aria-hidden />
                <h3 className="type-section-title flex-1 truncate">{label}</h3>
              </div>
              <div aria-hidden className="flex flex-col gap-2">
                <div className="h-control rounded-component bg-hover opacity-50" />
                <div className="h-control rounded-component bg-hover opacity-30" />
              </div>
            </section>
          )
        })}
      </div>
    )
  else if (!verified && state.error === null)
    content = (
      <EmptyState title="Reading tasks…">
        <Spinner />
      </EmptyState>
    )
  else if (!verified) content = null
  else if (scoped?.status === 'problem')
    content = (
      <EmptyState title={`${scoped.name}’s tasks couldn’t be read`}>
        <p className="type-description max-w-md">
          {scoped.message} {RECOVERY[scoped.problem]}
        </p>
      </EmptyState>
    )
  else if (inScope.length === 0)
    content = (
      <EmptyState
        title={
          scope.kind === 'all'
            ? 'No project has a task workflow'
            : 'No project in this workspace has a task workflow'
        }
      >
        <p className="type-description max-w-md">
          A project’s tasks show here when its .hatfield/settings.yaml names a task repository under
          extensions.settings.task_workflow. A repository added with Add project in the side panel
          shows under All projects.
        </p>
      </EmptyState>
    )
  // Every project in scope failed: their notices say why.
  else if (listed.length === 0) content = null
  else if (ordered.length === 0 && query.trim() !== '')
    content = (
      <EmptyState title={`No ${partial ? 'shown ' : ''}tasks match “${query.trim()}”`}>
        <Button variant="outline" onClick={() => state.setQuery('')}>
          Clear filter
        </Button>
      </EmptyState>
    )
  // With a shown stage still being read, its column says so rather than an empty board.
  else if (
    ordered.length === 0 &&
    !(state.loading && listed.some((each) => stages.some((stage) => !each.stages[stage].read)))
  )
    content = (
      <EmptyState
        title={partial ? 'No tasks shown' : hideDone ? 'No active tasks' : 'No tasks yet'}
      />
    )
  else if (groupByProject)
    content = (
      <div className="flex flex-col gap-5 px-6 pb-6">
        {visible.map((each) => {
          const repository = byId.get(each.repository)
          if (repository === undefined) return null
          const count = ACTIVE_STAGES.reduce(
            (sum, stage) => sum + (each.stages.get(stage)?.length ?? 0),
            0
          )
          return (
            <section key={each.repository} aria-label={`${repository.name} tasks`}>
              <h2 className="mb-2 flex items-center gap-2">
                <TaskProjectMark
                  repository={repository.id}
                  name={repository.name}
                  className="type-project-row"
                />
                <span className="type-hint">{count} active</span>
              </h2>
              <div className={COLUMNS}>
                {stages.map((stage) => {
                  const tasks = each.stages.get(stage) ?? []
                  const read = repository.status === 'listed' ? repository.stages[stage] : undefined
                  const unread =
                    query.trim() === '' && read !== undefined && read.total > read.tasks.length
                  const totals =
                    read === undefined
                      ? { read: 0, total: 0, reading: false }
                      : { read: read.tasks.length, total: read.total, reading: !read.read }
                  return (
                    <div
                      key={stage}
                      role="group"
                      aria-label={`${repository.name}, ${TASK_STAGES[stage].label}`}
                      className={cn(
                        'flex flex-col gap-2 rounded-island p-2',
                        TASK_STAGES[stage].surface
                      )}
                    >
                      <StageHeading
                        stage={stage}
                        count={tasks.length}
                        total={unread && read !== undefined ? read.total : null}
                      />
                      {tasks.map((entry) => (
                        <TaskCard
                          key={entry.key}
                          entry={entry}
                          repositoryName={repository.name}
                          showProject={false}
                          onOpen={openTask}
                        />
                      ))}
                      <StageFooter
                        totals={totals}
                        searching={searching}
                        loading={state.loading}
                        {...(stage === 'DONE'
                          ? {
                              history: {
                                label: `All completed tasks of ${repository.name} in History`,
                                open: () => {
                                  state.setScope({ kind: 'repository', id: repository.id })
                                  setView('history')
                                }
                              }
                            }
                          : {})}
                      />
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    )
  else
    content = (
      <div className={cn(COLUMNS, 'items-start px-6 pb-6')}>
        {stages.map((stage) => {
          const tasks = stageTasks(visible, stage)
          const totals = stageTotals(repositories, scope, stage)
          const unread = query.trim() === '' && totals.total > totals.read ? totals : null
          return (
            <section
              key={stage}
              aria-labelledby={`task-stage-${stage}`}
              className={cn('flex flex-col gap-2 rounded-island p-2', TASK_STAGES[stage].surface)}
            >
              <StageHeading
                id={`task-stage-${stage}`}
                stage={stage}
                count={unread?.read ?? tasks.length}
                total={unread?.total ?? null}
              />
              {tasks.map((entry) => (
                <TaskCard
                  key={entry.key}
                  entry={entry}
                  repositoryName={byId.get(entry.repository)?.name ?? entry.repository}
                  showProject
                  onOpen={openTask}
                />
              ))}
              <StageFooter
                totals={totals}
                searching={searching}
                loading={state.loading}
                {...(stage === 'DONE'
                  ? {
                      history: {
                        label: `All completed tasks of ${scopeLabel} in History`,
                        open: () => setView('history')
                      }
                    }
                  : {})}
              />
            </section>
          )
        })}
      </div>
    )

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-6 pt-5 pb-3">
        <h1 className="type-display">Tasks</h1>
        <TasksViewSwitch />
        <span className="type-description border-l border-separator pl-4">{scopeLabel}</span>
        <span className="flex-1" />
        {syncedAt === null ? null : <span className="type-hint">Updated {ageText(syncedAt)}</span>}
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh tasks"
          disabled={state.loading || key === null}
          onClick={refresh}
        >
          {state.loading ? <Spinner aria-hidden /> : <RotateCw aria-hidden />}
        </Button>
        <span className="type-hint flex items-center gap-1" title="Nothing here changes GitHub">
          <Lock className="size-3.5" aria-hidden />
          Read-only
        </span>
      </header>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 pb-3">
        {warmConfirming ? (
          <span className="type-hint mr-2">Confirming account…</span>
        ) : (
          <span className="type-body mr-2 tabular-nums">
            {activeCount} active
            {hideDone ? null : <span className="type-hint"> · {doneCount} recent done</span>}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={!hideDone}
          onClick={() => state.setHideDone(!hideDone)}
          className={cn(!hideDone && 'bg-selection-inactive')}
        >
          <Check aria-hidden className={cn(hideDone && 'opacity-0')} />
          Show done
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={groupByProject}
          onClick={() => state.setGroupByProject(!groupByProject)}
          className={cn(groupByProject && 'bg-selection-inactive')}
        >
          <Rows3 aria-hidden />
          Group by project
        </Button>
        <span className="flex-1" />
        <label className="flex h-control w-64 max-w-full items-center gap-2 rounded-component border border-input-border bg-input px-2 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            aria-label="Find a task"
            placeholder="Find a task…"
            spellCheck={false}
            value={query}
            onChange={(event) => state.setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query !== '') {
                event.stopPropagation()
                state.setQuery('')
              }
            }}
            className="type-body min-w-0 flex-1 bg-transparent text-input-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
      {/* Notices scroll with the board, so many of them can't push the tasks out of reach. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Notices repositories={inScope} stages={stages} error={state.error} refresh={refresh} />
        {content}
      </div>
      <TaskDetailsDialog
        tasks={ordered}
        selected={selected}
        opener={opener}
        repositories={byId}
        onSelect={select}
        onClose={() => setSelection(null)}
        terminals
      />
    </div>
  )
}
