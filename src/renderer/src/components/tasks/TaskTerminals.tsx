import { useState } from 'react'
import { ArrowUpRight, Link2, Play, Unlink } from 'lucide-react'
import { AgentCheckoutItems, useAgentCheckouts } from '@/components/terminal/AgentCheckoutItems'
import {
  liveTerminalChoices,
  stateText,
  TerminalState,
  type TerminalPlace,
  useTerminalPlaces
} from '@/components/terminal/LiveTerminals'
import { isTerminalLive, selectTerminal } from '@/components/terminal/terminal-tab-controllers'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { notify } from '@/state/notification-store'
import type { BoardRepository } from '@/state/task-board-sync'
import { useTaskBoardStore } from '@/state/task-board-store'
import {
  beginTaskLaunch,
  launchStillWanted,
  linkOf,
  linkTask,
  taskLaunchEpoch,
  unlinkTerminal,
  useTaskTerminalLinkStore
} from '@/state/task-terminal-link-store'
import { sameTask, taskAccess, type TaskRef } from '@/state/task-terminal-links'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import { useTerminalStore } from '@/state/terminal-store'
import type { AgentProvider, SandboxKey } from '../../../../shared/agent-api'
import type { AgentCheckout } from '../../../../shared/agent-checkout'
import type { Task, TaskDetailsRequest } from '../../../../shared/task-board-api'
import type { BoardTask } from './visible-tasks'

/** The task as its repository's confirmed, current read names it; null while that isn't so. */
function confirmedTask(repository: BoardRepository | undefined, number: number): TaskRef | null {
  if (repository?.status !== 'listed' || repository.stale !== undefined) return null
  return { repository: repository.id, viewer: repository.viewer, number }
}

/** The confirmed task listing identity main validates before launching an agent for it. */
function confirmedLaunchRequest(
  repository: BoardRepository | undefined,
  task: Task
): TaskDetailsRequest | null {
  if (repository?.status !== 'listed' || repository.stale !== undefined) return null
  return {
    repository: repository.id,
    number: task.number,
    confirmation: repository.confirmation,
    viewer: repository.viewer,
    field: repository.field,
    stage: task.stage,
    updatedAt: task.updatedAt
  }
}

function openTerminal(terminalId: string): void {
  if (isTerminalLive(terminalId) && selectTerminal(terminalId)) return
  unlinkTerminal(terminalId)
  notify({ severity: 'warning', title: 'Terminal is no longer available' })
}

/** The live terminals linked to the task, in the order they were linked. */
function useLinkedTerminals(task: TaskRef | null): TerminalPlace[] {
  const links = useTaskTerminalLinkStore((state) => state.links)
  const { placeOf } = useTerminalPlaces()
  if (task === null) return []
  return links.flatMap((link) => {
    if (!sameTask(link, task)) return []
    return placeOf(link.terminalId) ?? []
  })
}

/**
 * On a task card, beside the button that opens the task: its linked terminals' state, a jump to
 * the one linked, or a choice among several. Shows nothing for a task without a live link.
 */
export function TaskTerminalJump({ entry }: { entry: BoardTask }): React.JSX.Element | null {
  const repository = useTaskBoardStore((state) =>
    state.verified ? state.repositories.find((each) => each.id === entry.repository) : undefined
  )
  const linked = useLinkedTerminals(confirmedTask(repository, entry.task.number))
  const [first] = linked
  if (first === undefined) return null
  const row = 'flex w-full justify-start gap-1.5 text-muted-foreground'
  if (linked.length === 1)
    return (
      <div className="px-1">
        <Button
          variant="ghost"
          size="xs"
          className={row}
          aria-label={`Open linked terminal: ${stateText(first)}`}
          title={`${first.name} · ${first.place}`}
          onClick={() => openTerminal(first.terminalId)}
        >
          <TerminalState terminal={first} />
          <ArrowUpRight className="ml-auto" aria-hidden />
        </Button>
      </div>
    )
  return (
    <div className="px-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className={row}
            aria-label={`Open a linked terminal: ${linked.length} linked`}
          >
            <TerminalState terminal={first} />
            <span className="ml-auto tabular-nums">+{linked.length - 1}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {linked.map((terminal) => (
            <DropdownMenuItem
              key={terminal.terminalId}
              aria-label={`Open terminal: ${stateText(terminal)}, ${terminal.place}`}
              onSelect={() => openTerminal(terminal.terminalId)}
            >
              <span className="flex min-w-0 flex-col">
                <TerminalState terminal={terminal} />
                <span className="type-hint truncate">{terminal.place}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const sameDestination = (a: AgentCheckout, b: AgentCheckout): boolean =>
  a.project === b.project && a.cwd === b.cwd

/**
 * Starts the provider's agent, as Settings configures it, in a new tab at the destination, and
 * ties its terminal to the task once it starts. The destination and listing are checked again first.
 */
async function startAgent(
  request: TaskDetailsRequest,
  provider: AgentProvider,
  destination: AgentCheckout,
  sandbox?: SandboxKey
): Promise<void> {
  const task: TaskRef = {
    repository: request.repository,
    viewer: request.viewer,
    number: request.number
  }
  const asked = taskLaunchEpoch()
  const fresh = await window.desktop.taskDestinations(request.repository).catch(() => null)
  // Tasks turned off meanwhile, even if back on: nothing starts, and nothing needs saying.
  if (!launchStillWanted(asked)) return
  const board = useTaskBoardStore.getState()
  const stillListed = board.repositories.some(
    (each) =>
      each.status === 'listed' &&
      each.stale === undefined &&
      each.id === request.repository &&
      each.confirmation === request.confirmation &&
      each.viewer === request.viewer &&
      each.field === request.field &&
      each.stages[request.stage].tasks.some(
        (eachTask) => eachTask.number === request.number && eachTask.updatedAt === request.updatedAt
      )
  )
  if (!board.verified || taskAccess(task, board.repositories) !== 'confirmed' || !stillListed) {
    notify({ severity: 'warning', title: 'The task is no longer confirmed for this account' })
    return
  }
  if (
    fresh === null ||
    fresh.generation !== currentTerminalGeneration() ||
    !fresh.destinations.some((each) => sameDestination(each, destination))
  ) {
    notify({
      severity: 'warning',
      title: 'The folder is no longer one of this task’s projects',
      body: 'Choose where to start the agent again.'
    })
    return
  }
  const token = beginTaskLaunch(task, fresh.generation)
  useTerminalStore.getState().openTerminal(
    destination.cwd,
    {
      provider,
      target: {
        project: destination.project,
        cwd: destination.cwd,
        generation: fresh.generation,
        task: request
      },
      ...(sandbox && { sandbox })
    },
    false,
    token
  )
}

function StartAgentMenu({ request }: { request: TaskDetailsRequest }): React.JSX.Element {
  const { checkouts, read } = useAgentCheckouts(() =>
    window.desktop
      .taskDestinations(request.repository)
      .then(({ generation, destinations }) => ({ generation, checkouts: destinations }))
  )
  return (
    <DropdownMenu onOpenChange={(open) => (open ? read() : undefined)}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="xs">
          <Play aria-hidden />
          Start agent
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-80">
        <AgentCheckoutItems
          dropdown
          checkouts={checkouts}
          reading="Finding the task’s projects…"
          none="No project in this workspace uses this repository"
          note={({ branch }) => branch}
          launch={(provider, destination, _generation, sandbox) =>
            void startAgent(request, provider, destination, sandbox)
          }
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function LinkTerminalMenu({ task }: { task: TaskRef }): React.JSX.Element {
  const links = useTaskTerminalLinkStore((state) => state.links)
  const { order, placeOf } = useTerminalPlaces()
  // Taken when the menu opens: a terminal that ended since is refused when chosen.
  const [open, setOpen] = useState<TerminalPlace[]>([])
  const choices = (): TerminalPlace[] => liveTerminalChoices(order, placeOf, () => false)
  const choose = (terminal: TerminalPlace, move: boolean): void => {
    const result = linkTask(task, terminal.terminalId, move)
    if (result === 'gone') notify({ severity: 'warning', title: 'Terminal is no longer available' })
    else if (result === 'unconfirmed')
      notify({
        severity: 'warning',
        title: 'The task is no longer confirmed for this account',
        body: 'Refresh the tasks, then link the terminal again.'
      })
    else if (result === 'linked-elsewhere')
      notify({
        severity: 'warning',
        title: 'The terminal was linked to another task meanwhile',
        body: 'Choose it again to move its link here.'
      })
  }
  const unlinked = open.filter((terminal) => linkOf(links, terminal.terminalId) === undefined)
  const elsewhere = open.filter((terminal) => {
    const link = linkOf(links, terminal.terminalId)
    return link !== undefined && !sameTask(link, task)
  })
  const item = (terminal: TerminalPlace, move: boolean) => (
    <DropdownMenuItem
      key={terminal.terminalId}
      aria-label={`${move ? 'Move link here: ' : ''}${terminal.name}, ${terminal.place}`}
      onSelect={() => choose(terminal, move)}
    >
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{terminal.name}</span>
        <span className="type-hint truncate">{terminal.place}</span>
      </span>
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu onOpenChange={(opened) => (opened ? setOpen(choices()) : undefined)}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="xs">
          <Link2 aria-hidden />
          Link terminal
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-80">
        {unlinked.length === 0 && elsewhere.length === 0 ? (
          <DropdownMenuItem disabled>No other open terminal</DropdownMenuItem>
        ) : null}
        {unlinked.map((terminal) => item(terminal, false))}
        {elsewhere.length === 0 ? null : (
          <>
            {unlinked.length === 0 ? null : <DropdownMenuSeparator />}
            {/* The other task isn't named: it may not be confirmed for this account. */}
            <DropdownMenuLabel>Move link here (linked to another task)</DropdownMenuLabel>
            {elsewhere.map((terminal) => item(terminal, true))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The task reader's Terminals: those linked, to open or unlink, and Start agent or Link terminal. */
export function TaskTerminalsDetail({
  repository,
  task
}: {
  repository: BoardRepository
  task: Task
}): React.JSX.Element | null {
  const ref = confirmedTask(repository, task.number)
  const request = confirmedLaunchRequest(repository, task)
  const linked = useLinkedTerminals(ref)
  if (ref === null || request === null) return null
  return (
    <div className="flex flex-col gap-1">
      <dt className="type-hint">Terminals</dt>
      <dd className="flex min-w-0 flex-col gap-2 text-foreground">
        {linked.length === 0 ? (
          <span className="type-hint">None linked</span>
        ) : (
          <ul aria-label="Linked terminals" className="flex flex-col gap-1">
            {linked.map((terminal) => (
              <li key={terminal.terminalId} className="flex min-w-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={`Open terminal: ${stateText(terminal)}, ${terminal.place}`}
                  onClick={() => openTerminal(terminal.terminalId)}
                  className="flex min-w-0 flex-1 flex-col items-start rounded-component px-1 py-0.5 text-left hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <TerminalState terminal={terminal} />
                  <span className="type-hint w-full truncate">{terminal.place}</span>
                </button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Unlink terminal: ${terminal.name}, ${terminal.place}`}
                  title="Unlink"
                  onClick={() => unlinkTerminal(terminal.terminalId)}
                >
                  <Unlink aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <span className="flex flex-wrap gap-1">
          <StartAgentMenu request={request} />
          <LinkTerminalMenu task={ref} />
        </span>
      </dd>
    </div>
  )
}
