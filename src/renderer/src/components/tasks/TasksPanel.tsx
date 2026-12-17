import { useEffect, useRef, useState } from 'react'
import {
  Boxes,
  Cloud,
  FolderGit2,
  Layers,
  Lock,
  Minus,
  MoreHorizontal,
  Plus,
  TriangleAlert,
  X
} from 'lucide-react'
import { HidePanelButton } from '@/components/shell/HidePanelButton'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import type { BoardRepository } from '@/state/task-board-sync'
import { useTaskBoardStore, useTaskScopeKey } from '@/state/task-board-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { ACTIVE_STAGES } from '../../../../shared/task-board-api'
import { AddTaskProjectDialog } from './AddTaskProjectDialog'
import { inTaskScope, type TaskScope } from './visible-tasks'

/** A repository's active tasks as read: recent Done ones never count as active. */
const taskCount = (repository: BoardRepository): number =>
  repository.status === 'listed'
    ? ACTIVE_STAGES.reduce((sum, stage) => sum + repository.stages[stage].tasks.length, 0)
    : 0

function ScopeRow({
  label,
  detail,
  description,
  count,
  selected,
  problem,
  icon,
  onSelect,
  onKeyDown
}: {
  label: string
  /** Where a project comes from, shown after its name. */
  detail?: string
  /** The row's full identity and origin, for its tooltip and screen readers. */
  description?: string
  count: number | null
  selected: boolean
  problem?: string
  icon: React.ReactNode
  onSelect: () => void
  onKeyDown?: (event: React.KeyboardEvent) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-description={description}
      title={[description, problem].filter((each) => each !== undefined).join('\n') || undefined}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className={cn(
        'type-tree-row flex h-tree-row w-full min-w-0 items-center gap-2 rounded-component px-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        selected && 'bg-selection-inactive hover:bg-selection-inactive'
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail === undefined ? null : <span className="type-hint shrink-0">{detail}</span>}
      {problem === undefined ? null : (
        <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-label={problem} />
      )}
      {count === null ? null : <span className="type-hint tabular-nums">{count}</span>}
    </button>
  )
}

const fullName = (repository: BoardRepository): string => {
  const host = /^[^/]+\/[^/]+\/[^/]+$/.test(repository.id) ? '' : 'github.com/'
  return `${host}${repository.id}`
}

/** Where a project row comes from: the workspace's projects, Tasks' own choice, or both. */
function origin(repository: BoardRepository): { detail: string; description: string } {
  const workspace = repository.projects.length > 0
  const { added } = repository
  const name = fullName(repository)
  if (added === null)
    return {
      detail: 'Workspace',
      description: `${name}, named by ${repository.projects.join(', ')} in this workspace. Change its workflow in that project’s settings.`
    }
  const how =
    added.origin === 'imported'
      ? 'Previously tracked in GitHub. Removing this project only changes Tasks.'
      : 'Added in Tasks. Removing this project only changes Tasks.'
  return {
    detail: workspace ? 'Workspace · added' : added.origin === 'imported' ? 'Imported' : 'Added',
    description: `${name}, for ${added.account}. ${how}${
      workspace ? ` ${repository.projects.join(', ')} in this workspace also name it.` : ''
    }`
  }
}

/** What removing an added project leaves, said before and after. */
const remains = (workspace: readonly string[]): string =>
  workspace.length > 0
    ? `It stays listed while ${workspace.join(', ')} in this workspace name it.`
    : 'GitHub is unchanged.'

/** A project's row: select its tasks; remove an added one from its menu, context menu or Delete. */
function ProjectRow({
  repository,
  count,
  selected,
  onSelect
}: {
  repository: BoardRepository
  count: number | null
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  const removeProject = useTaskBoardStore((state) => state.removeProject)
  const { detail, description } = origin(repository)
  const added = repository.added !== null
  const remove = (): void => removeProject(repository)
  const label = `Remove ${repository.name} from Tasks`
  const row = (
    <div className="flex min-w-0 items-center gap-0.5">
      <ScopeRow
        label={repository.name}
        detail={detail}
        description={description}
        count={count}
        selected={selected}
        {...(repository.status === 'problem' ? { problem: repository.message } : {})}
        icon={
          repository.projects.length === 0 ? (
            <Cloud className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )
        }
        onSelect={onSelect}
        {...(added
          ? {
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.key !== 'Delete') return
                event.preventDefault()
                remove()
              }
            }
          : {})}
      />
      {added ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-muted-foreground"
              aria-label={`Project actions: ${repository.name}`}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="type-hint max-w-64 whitespace-normal">
              {remains(repository.projects)}
            </DropdownMenuLabel>
            <DropdownMenuItem onSelect={remove}>
              <Minus aria-hidden />
              {label}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent>
        {added ? (
          <ContextMenuItem onSelect={remove}>
            <Minus aria-hidden />
            {label}
          </ContextMenuItem>
        ) : (
          <ContextMenuItem disabled className="max-w-64 whitespace-normal">
            {repository.name} comes from this workspace. Change its workflow in the project’s
            settings.
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** The Tasks side panel: which projects the board shows, and the projects added to Tasks. */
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
  const projectsProblem = useTaskBoardStore((state) => (current ? state.projectsProblem : null))
  // Only beside the confirmed board it was made on: never carried to another account or opening.
  const removed = useTaskBoardStore((state) => (verified ? state.removed : null))
  const projectError = useTaskBoardStore((state) => (verified ? state.projectError : null))
  const undoRemove = useTaskBoardStore((state) => state.undoRemove)
  const dismissRemoved = useTaskBoardStore((state) => state.dismissRemoved)
  const workspaceEmpty = useWorkspaceStore((state) => state.workspace?.folders.length === 0)
  const stored = useTaskBoardStore((state) => state.scope)
  // As on the board: with no workspace folders, the projects added to Tasks are all there is.
  const scope: TaskScope = workspaceEmpty && stored.kind === 'workspace' ? { kind: 'all' } : stored
  const setScope = useTaskBoardStore((state) => state.setScope)
  // The scope Add project was opened for: a check or preview goes once the board it was made
  // beside is no longer the confirmed one shown.
  const opening = useTaskBoardStore((state) => `${state.key ?? ''} ${state.opening}`)
  const [addingFor, setAddingFor] = useState<string | null>(null)
  const adding = verified && addingFor === opening
  const addButton = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const countIn = (kind: TaskScope): number | null =>
    verified
      ? repositories
          .filter((repository) => inTaskScope(repository, kind))
          .reduce((sum, repository) => sum + taskCount(repository), 0)
      : null

  return (
    <>
      <div className="flex h-panel-header shrink-0 items-center gap-1 pt-1 pr-2 pl-4">
        <h2 className="type-panel-title flex-1 truncate">Tasks</h2>
        <HidePanelButton view="tasks" />
      </div>
      <div ref={panel} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-2">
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
          <ScopeRow
            label="All projects"
            count={countIn({ kind: 'all' })}
            selected={scope.kind === 'all'}
            icon={<Boxes className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            onSelect={() => setScope({ kind: 'all' })}
          />
        </div>
        <div role="group" aria-labelledby="tasks-projects" className="flex flex-col gap-0.5">
          <h3 id="tasks-projects" className="type-group-label px-2 pb-1">
            Projects
          </h3>
          {repositories.map((repository) => (
            <ProjectRow
              key={repository.id}
              repository={repository}
              count={verified && repository.status === 'listed' ? taskCount(repository) : null}
              selected={scope.kind === 'repository' && scope.id === repository.id}
              onSelect={() => setScope({ kind: 'repository', id: repository.id })}
            />
          ))}
          {verified && repositories.length === 0 ? (
            <p className="type-hint px-2">
              No project yet. Add a repository, or open a folder whose settings name one.
            </p>
          ) : null}
          {projectsProblem === null ? null : (
            <p className="type-hint px-2 text-warning">{projectsProblem}</p>
          )}
          <Button
            ref={addButton}
            variant="ghost"
            size="xs"
            className="justify-start text-muted-foreground"
            disabled={!verified}
            onClick={() => setAddingFor(opening)}
          >
            <Plus aria-hidden />
            Add project
          </Button>
        </div>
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
      {removed === null && projectError === null ? null : (
        <div
          role="status"
          className="flex shrink-0 items-start gap-2 border-t border-separator px-4 py-2"
        >
          <p className="type-hint min-w-0 flex-1">
            {removed === null
              ? projectError
              : `Project removed from Tasks. ${
                  removed.workspace ? 'A workspace project still lists it.' : 'GitHub is unchanged.'
                }`}
          </p>
          {removed === null ? null : (
            <Button size="xs" variant="outline" onClick={undoRemove}>
              Undo
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss"
            className="text-muted-foreground"
            onClick={dismissRemoved}
          >
            <X aria-hidden />
          </Button>
        </div>
      )}
      <p className="type-hint flex shrink-0 items-center gap-2 border-t border-separator px-4 py-2">
        <Lock className="size-3.5" aria-hidden />
        Read-only workflow · projects are local
      </p>
      <AddTaskProjectDialog
        open={adding}
        onOpenChange={(open) => {
          if (!open) setAddingFor(null)
        }}
        returnFocus={() => {
          // Back to Add project, or, while a read disables it, the scope shown; never out of this
          // panel once it has gone.
          const target = [
            addButton.current,
            panel.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')
          ].find((each) => each?.isConnected === true && !each.matches(':disabled'))
          target?.focus()
        }}
      />
    </>
  )
}
