import { useEffect, useMemo, useState } from 'react'
import { Check, Lock, RotateCw, Rows3, Search, SquareKanban, TriangleAlert } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { ageText } from '@/lib/elapsed-time'
import type { BoardRepository } from '@/state/task-board-sync'
import { WelcomeScreen } from '@/components/workspace/WelcomeScreen'
import { useTaskBoardStore, useTaskScopeKey } from '@/state/task-board-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import type { TaskSourceProblem, WorkflowStage } from '../../../../shared/task-board-api'
import { TaskCard } from './TaskCard'
import { TaskDetailsDialog } from './TaskDetailsDialog'
import { TaskProjectMark } from './TaskProjectMark'
import { TASK_STAGES } from './task-stages'
import {
  type BoardTask,
  inTaskScope,
  shownStages,
  stageTasks,
  type TaskScope,
  visibleTasks
} from './visible-tasks'

/** What to do about a repository whose tasks couldn't be read. */
const RECOVERY: Record<TaskSourceProblem, string> = {
  'no-gh': 'Install the GitHub CLI, then refresh.',
  'signed-out': 'Run gh auth login in a terminal, then refresh.',
  inaccessible: 'Check that the signed-in gh account can read the repository.',
  'no-field': 'Check task_workflow.workflow_field in the project’s .hatfield/settings.yaml.',
  'ambiguous-field': 'Give the workflow field a name no other issue field has.',
  'unsupported-field':
    'The field must be single-select with TODO, IN-PROGRESS, CODE-REVIEW and DONE options.',
  unavailable: 'Refresh to try again.',
  'account-changed': 'Refresh to read them for the signed-in account.',
  failed: 'Refresh to try again.'
}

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

/** How many tasks of the stage GitHub holds beyond those read, for the repositories in view; null when none. */
function unreadTotal(
  repositories: readonly BoardRepository[],
  scope: TaskScope,
  stage: WorkflowStage
): { read: number; total: number } | null {
  let read = 0
  let total = 0
  for (const repository of repositories) {
    if (repository.status !== 'listed' || !inTaskScope(repository, scope)) continue
    read += repository.stages[stage].tasks.length
    total += repository.stages[stage].total
  }
  return total > read ? { read, total } : null
}

/** Where the repository's tasks aren't all shown: stages with more on GitHub than were read, or left out. */
function partialStages(
  repository: Extract<BoardRepository, { status: 'listed' }>,
  stages: readonly WorkflowStage[]
): string[] {
  return stages.flatMap((stage) => {
    const { tasks, total, dropped } = repository.stages[stage]
    const parts = [
      ...(total > tasks.length ? [`${tasks.length} of ${total} read`] : []),
      ...(dropped > 0 ? [`${dropped} left out (changed since, or unreadable)`] : [])
    ]
    return parts.length === 0 ? [] : [`${TASK_STAGES[stage].label}: ${parts.join(', ')}`]
  })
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
      const partial = partialStages(repository, stages)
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
        ...(partial.length === 0
          ? []
          : [
              {
                key: `${repository.id}-partial`,
                title: `${repository.name}: not every task is shown`,
                text: `${partial.join('; ')}. Search and counts cover the tasks shown.`,
                retry: false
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
  // With no workspace folders, the pinned repositories are all there is to show.
  const stored = state.scope
  const scope: TaskScope = useMemo(
    () => (workspaceEmpty && stored.kind === 'workspace' ? { kind: 'tracked' } : stored),
    [workspaceEmpty, stored]
  )
  // Tasks show once the signed-in account has been confirmed since the view opened, for this scope.
  const verified = state.verified && state.key === key
  const repositories = useMemo(
    () => (verified ? state.repositories : []),
    [verified, state.repositories]
  )
  const [selected, setSelected] = useState<string | null>(null)
  // The card the details were opened from gets the focus back when they close.
  const [opener, setOpener] = useState<string | null>(null)
  const openTask = (task: string): void => {
    setOpener(task)
    setSelected(task)
  }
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
  const partial = listed.some((each) => partialStages(each, stages).length > 0)
  const fresh = listed.flatMap((each) =>
    each.stale === undefined && each.readAt !== null ? [each.readAt] : []
  )
  const syncedAt = fresh.length === 0 ? null : Math.max(...fresh)

  let content: React.ReactNode
  if (workspaceEmpty && verified && repositories.length === 0) return <WelcomeScreen />
  if (!verified && state.error === null)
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
          scope.kind === 'tracked'
            ? 'No tracked repository has a task workflow'
            : 'No project in this workspace has a task workflow'
        }
      >
        <p className="type-description max-w-md">
          A project’s tasks show here when its .hatfield/settings.yaml names a task repository under
          extensions.settings.task_workflow. A repository pinned in the GitHub view with its
          workflow field shows under All tracked.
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
  else if (ordered.length === 0)
    content = (
      <EmptyState
        title={partial ? 'No tasks shown' : hideDone ? 'No open tasks' : 'No tasks yet'}
      />
    )
  else if (groupByProject)
    content = (
      <div className="flex flex-col gap-5 px-6 pb-6">
        {visible.map((each) => {
          const repository = byId.get(each.repository)
          if (repository === undefined) return null
          const count = stages.reduce(
            (sum, stage) => sum + (each.stages.get(stage)?.length ?? 0),
            0
          )
          return (
            <section key={each.repository} aria-label={`${repository.name} tasks`}>
              <h2 className="mb-2 flex items-center gap-2">
                <TaskProjectMark
                  repository={repository.id}
                  name={repository.name}
                  large
                  className="type-project-row"
                />
                <span className="type-hint">
                  {count} {count === 1 ? 'task' : 'tasks'}
                </span>
              </h2>
              <div className={COLUMNS}>
                {stages.map((stage) => {
                  const tasks = each.stages.get(stage) ?? []
                  const read = repository.status === 'listed' ? repository.stages[stage] : undefined
                  const unread =
                    query.trim() === '' && read !== undefined && read.total > read.tasks.length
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
          const unread = query.trim() === '' ? unreadTotal(repositories, scope, stage) : null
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
              {unread === null ? null : (
                <p className="type-hint px-1 pb-1">
                  {unread.total - unread.read} more in this stage aren’t shown here.
                </p>
              )}
            </section>
          )
        })}
      </div>
    )

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-6 pt-5 pb-3">
        <h1 className="type-display">Tasks</h1>
        <span className="type-description border-l border-separator pl-4">
          {scoped?.name ?? (scope.kind === 'tracked' ? 'All tracked' : 'Current workspace')}
        </span>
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
        <span className="type-body mr-2 tabular-nums">
          {ordered.length} {ordered.length === 1 ? 'task' : 'tasks'}
        </span>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={hideDone}
          onClick={() => state.setHideDone(!hideDone)}
          className={cn(hideDone && 'bg-selection-inactive')}
        >
          <Check aria-hidden className={cn(!hideDone && 'opacity-0')} />
          Hide done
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
        onSelect={setSelected}
        onClose={() => setSelected(null)}
      />
    </div>
  )
}
