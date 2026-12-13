import { useEffect } from 'react'
import { FolderGit2, Layers, Lock, Pin, TriangleAlert } from 'lucide-react'
import { HidePanelButton } from '@/components/shell/HidePanelButton'
import { cn } from '@/lib/class-names'
import type { BoardRepository } from '@/state/task-board-sync'
import { useTaskBoardStore, useTaskScopeKey } from '@/state/task-board-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { inTaskScope, shownStages, type TaskScope } from './visible-tasks'

/** The tasks the board shows of a repository unfiltered: those read, Done's left out when hidden. */
const taskCount = (repository: BoardRepository, hideDone: boolean): number =>
  repository.status === 'listed'
    ? shownStages(hideDone).reduce((sum, stage) => sum + repository.stages[stage].tasks.length, 0)
    : 0

function ScopeRow({
  label,
  count,
  selected,
  problem,
  icon,
  onSelect
}: {
  label: string
  count: number | null
  selected: boolean
  problem?: string
  icon: React.ReactNode
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={problem}
      onClick={onSelect}
      className={cn(
        'type-tree-row flex h-tree-row w-full items-center gap-2 rounded-component px-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        selected && 'bg-selection-inactive hover:bg-selection-inactive'
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {problem === undefined ? null : (
        <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-label={problem} />
      )}
      {count === null ? null : <span className="type-hint tabular-nums">{count}</span>}
    </button>
  )
}

/** The Tasks side panel: which of the workspace's projects the board shows. */
export function TasksPanel(): React.JSX.Element {
  // The panel stays when the board gives way (an emptied workspace): it forgets another scope's board.
  const key = useTaskScopeKey()
  const follow = useTaskBoardStore((state) => state.follow)
  useEffect(() => follow(key), [key, follow])
  // Nothing of another scope's board, nor tasks not yet confirmed for the signed-in account.
  const current = useTaskBoardStore((state) => state.key === key)
  const verified = useTaskBoardStore((state) => state.verified) && current
  const read = useTaskBoardStore((state) => state.repositories)
  const repositories = verified ? read : []
  const listedUnconfigured = useTaskBoardStore((state) => state.unconfigured)
  const unconfigured = current ? listedUnconfigured : []
  const workspaceEmpty = useWorkspaceStore((state) => state.workspace?.folders.length === 0)
  const stored = useTaskBoardStore((state) => state.scope)
  // As on the board: with no workspace folders, the pinned repositories are all there is.
  const scope: TaskScope =
    workspaceEmpty && stored.kind === 'workspace' ? { kind: 'tracked' } : stored
  const hideDone = useTaskBoardStore((state) => state.hideDone)
  const setScope = useTaskBoardStore((state) => state.setScope)
  const countIn = (kind: TaskScope): number | null =>
    verified
      ? repositories
          .filter((repository) => inTaskScope(repository, kind))
          .reduce((sum, repository) => sum + taskCount(repository, hideDone), 0)
      : null
  const pinned = repositories.some((repository) => repository.projects.length === 0)
  const row = (repository: BoardRepository): React.JSX.Element => (
    <ScopeRow
      key={repository.id}
      label={repository.name}
      count={verified && repository.status === 'listed' ? taskCount(repository, hideDone) : null}
      selected={scope.kind === 'repository' && scope.id === repository.id}
      {...(repository.status === 'problem' ? { problem: repository.message } : {})}
      icon={
        repository.projects.length === 0 ? (
          <Pin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )
      }
      onSelect={() => setScope({ kind: 'repository', id: repository.id })}
    />
  )

  return (
    <>
      <div className="flex h-panel-header shrink-0 items-center gap-1 pt-1 pr-2 pl-4">
        <h2 className="type-panel-title flex-1 truncate">Tasks</h2>
        <HidePanelButton view="tasks" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-2">
        <div role="group" aria-labelledby="tasks-scope" className="flex flex-col gap-0.5">
          <h3 id="tasks-scope" className="type-group-label px-2 pb-1">
            Scope
          </h3>
          {workspaceEmpty ? null : (
            <ScopeRow
              label="Current workspace"
              count={countIn({ kind: 'workspace' })}
              selected={scope.kind === 'workspace'}
              icon={<Layers className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
              onSelect={() => setScope({ kind: 'workspace' })}
            />
          )}
          {pinned ? (
            <ScopeRow
              label="All tracked"
              count={countIn({ kind: 'tracked' })}
              selected={scope.kind === 'tracked'}
              icon={<Layers className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
              onSelect={() => setScope({ kind: 'tracked' })}
            />
          ) : null}
        </div>
        {repositories.some((repository) => repository.projects.length > 0) ? (
          <div role="group" aria-labelledby="tasks-projects" className="flex flex-col gap-0.5">
            <h3 id="tasks-projects" className="type-group-label px-2 pb-1">
              Projects
            </h3>
            {repositories.filter((repository) => repository.projects.length > 0).map(row)}
          </div>
        ) : null}
        {pinned ? (
          <div role="group" aria-labelledby="tasks-pinned" className="flex flex-col gap-0.5">
            <h3 id="tasks-pinned" className="type-group-label px-2 pb-1">
              Pinned
            </h3>
            {repositories.filter((repository) => repository.projects.length === 0).map(row)}
          </div>
        ) : null}
        {unconfigured.length === 0 ? null : (
          <div role="group" aria-labelledby="tasks-unconfigured" className="flex flex-col gap-1">
            <h3 id="tasks-unconfigured" className="type-group-label px-2 pb-1">
              Without a task workflow
            </h3>
            {unconfigured.map((project) => (
              <p key={project.name} className="flex flex-col px-2">
                <span className="type-tree-row truncate text-muted-foreground">{project.name}</span>
                {project.problem === null ? null : (
                  <span className="type-hint text-warning">{project.problem}</span>
                )}
              </p>
            ))}
          </div>
        )}
      </div>
      <p className="type-hint flex shrink-0 items-center gap-2 border-t border-separator px-4 py-2">
        <Lock className="size-3.5" aria-hidden />
        Read-only workflow
      </p>
    </>
  )
}
