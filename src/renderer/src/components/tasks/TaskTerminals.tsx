import { useState } from 'react'
import { ArrowUpRight, Link2, Play, SquareTerminal, Unlink } from 'lucide-react'
import { AgentLaunchItem } from '@/components/terminal/AgentLaunchItem'
import { AgentProviderIcon } from '@/components/icons/AgentProviderIcon'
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
import { Spinner } from '@/components/ui/spinner'
import {
  agentSessionIdentity,
  sessionState,
  statuses
} from '@/components/workspace/AgentSessionRows'
import { cn } from '@/lib/class-names'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { notify } from '@/state/notification-store'
import { useEnabledAgentProviders } from '@/state/settings-store'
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
import {
  AGENT_PROVIDERS,
  type AgentProvider,
  type SandboxKey,
  type AgentSession
} from '../../../../shared/agent-api'
import type { TaskDestination } from '../../../../shared/task-link-api'
import { tabLabels } from '../editor/editor-tab-labels'
import { pinnedTabIds, stripOrder } from '@/state/pinned-sessions'
import { terminalPlaces } from './terminal-places'
import type { BoardTask } from './visible-tasks'

/** The task as its repository's confirmed, current read names it; null while that isn't so. */
function confirmedTask(repository: BoardRepository | undefined, number: number): TaskRef | null {
  if (repository?.status !== 'listed' || repository.stale !== undefined) return null
  return { repository: repository.id, viewer: repository.viewer, number }
}

/** A terminal of this window, as a person tells it apart: its agent, its tab and its pane. */
type TerminalPlace = {
  terminalId: string
  name: string
  place: string
  /** The agent's live record; none for a shell or an agent that hasn't reported. */
  session: AgentSession | undefined
}

/** This window's terminals in strip order, and each one's place told apart from the others'. */
function useTerminalPlaces(): {
  order: string[]
  placeOf: (terminalId: string) => TerminalPlace | undefined
} {
  const tabs = useTerminalStore((state) => state.tabs)
  const tabTerminals = useTerminalStore((state) => state.tabTerminals)
  const pinned = useTerminalStore((state) => state.pinned)
  const sessions = useAgentSessionStore((state) => state.sessions)
  const strip = stripOrder(tabs, pinnedTabIds(tabTerminals, sessions, pinned))
  const places = terminalPlaces(strip, tabTerminals)
  return {
    order: strip.flatMap((tab) => tabTerminals[tab.id] ?? []),
    placeOf: (terminalId) => {
      const place = places.get(terminalId)
      if (place === undefined) return undefined
      const session = sessions.find(
        (each) => each.terminalId === terminalId && each.process === 'running'
      )
      return {
        terminalId,
        name: session
          ? `${AGENT_PROVIDERS[session.provider]} · ${agentSessionIdentity(session).displayName}`
          : 'Shell',
        place,
        session
      }
    }
  }
}

/** What the terminal's agent last reported; a shell, or an agent that hasn't said, claims nothing. */
function TerminalState({ terminal }: { terminal: TerminalPlace }): React.JSX.Element {
  const state = terminal.session ? sessionState(terminal.session) : null
  const status = state === null ? null : statuses[state]
  if (status === null)
    return (
      <span className="flex min-w-0 items-center gap-1">
        {terminal.session ? (
          <AgentProviderIcon provider={terminal.session.provider} className="size-3.5 shrink-0" />
        ) : (
          <SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="truncate">
          {terminal.session ? AGENT_PROVIDERS[terminal.session.provider] : 'Shell'}
        </span>
      </span>
    )
  return (
    <span className="flex min-w-0 items-center gap-1">
      <status.icon className={cn('size-3.5 shrink-0', status.color)} aria-hidden />
      <span className="truncate">
        {terminal.session ? `${AGENT_PROVIDERS[terminal.session.provider]} · ` : ''}
        {status.label}
      </span>
    </span>
  )
}

const stateText = (terminal: TerminalPlace): string => {
  const state = terminal.session ? sessionState(terminal.session) : null
  return [terminal.name, state === null ? null : statuses[state].label].filter(Boolean).join(', ')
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

/** Where an agent for the task can start, read from the workspace's own settings when asked. */
type Destinations =
  | { status: 'reading' }
  | { status: 'failed' }
  | { status: 'read'; generation: number; destinations: TaskDestination[] }

const sameDestination = (a: TaskDestination, b: TaskDestination): boolean =>
  a.project === b.project && a.cwd === b.cwd

/**
 * Starts the provider's agent, as Settings configures it, in a new tab at the destination, and
 * ties its terminal to the task once it starts. The destination is checked again first.
 */
async function startAgent(
  task: TaskRef,
  provider: AgentProvider,
  destination: TaskDestination,
  sandbox?: SandboxKey
): Promise<void> {
  const asked = taskLaunchEpoch()
  const fresh = await window.desktop.taskDestinations(task.repository).catch(() => null)
  // Tasks turned off meanwhile, even if back on: nothing starts, and nothing needs saying.
  if (!launchStillWanted(asked)) return
  const board = useTaskBoardStore.getState()
  if (!board.verified || taskAccess(task, board.repositories) !== 'confirmed') {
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
      target: { project: destination.project, cwd: destination.cwd },
      ...(sandbox && { sandbox })
    },
    false,
    token
  )
}

function StartAgentMenu({ task }: { task: TaskRef }): React.JSX.Element {
  const providers = useEnabledAgentProviders()
  const [destinations, setDestinations] = useState<Destinations>({ status: 'reading' })
  const read = (): void => {
    setDestinations({ status: 'reading' })
    window.desktop
      .taskDestinations(task.repository)
      .then((found) => setDestinations({ status: 'read', ...found }))
      .catch(() => setDestinations({ status: 'failed' }))
  }
  let items: React.ReactNode
  if (providers.length === 0)
    items = <DropdownMenuItem disabled>No agent is turned on in Settings</DropdownMenuItem>
  else if (destinations.status === 'reading')
    items = (
      <DropdownMenuItem disabled>
        <Spinner aria-hidden />
        Finding the task’s projects…
      </DropdownMenuItem>
    )
  else if (destinations.status === 'failed')
    items = <DropdownMenuItem disabled>The workspace’s projects couldn’t be read</DropdownMenuItem>
  else if (destinations.destinations.length === 0)
    items = (
      <DropdownMenuItem disabled>
        No project in this workspace uses this repository
      </DropdownMenuItem>
    )
  else {
    // Folders of the same name show the parent folders that tell them apart, as terminal tabs do.
    const labels = tabLabels(destinations.destinations.map((destination) => destination.cwd))
    items = destinations.destinations.map((destination, index) => {
      const folder = labels.get(destination.cwd)?.folder
      const label = folder ? `${destination.name} · ${folder}` : destination.name
      return (
        <div key={destination.cwd} role="group" aria-label={label}>
          {index > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuLabel className="flex flex-col" title={destination.cwd}>
            <span className="truncate">{label}</span>
            {destination.branch === null ? null : (
              <span className="type-hint truncate">{destination.branch}</span>
            )}
          </DropdownMenuLabel>
          {providers.map((provider) => (
            <AgentLaunchItem
              dropdown
              key={provider}
              provider={provider}
              cwd={destination.cwd}
              project={destination.project}
              suffix={` in ${label}`}
              launch={(sandbox) => void startAgent(task, provider, destination, sandbox)}
            />
          ))}
        </div>
      )
    })
  }
  return (
    <DropdownMenu onOpenChange={(open) => (open ? read() : undefined)}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="xs">
          <Play aria-hidden />
          Start agent
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-80">
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function LinkTerminalMenu({ task }: { task: TaskRef }): React.JSX.Element {
  const links = useTaskTerminalLinkStore((state) => state.links)
  const { order, placeOf } = useTerminalPlaces()
  // Taken when the menu opens: a terminal that ended since is refused when chosen.
  const [open, setOpen] = useState<TerminalPlace[]>([])
  const choices = (): TerminalPlace[] =>
    order.flatMap((terminalId) => (isTerminalLive(terminalId) ? (placeOf(terminalId) ?? []) : []))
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
  number
}: {
  repository: BoardRepository
  number: number
}): React.JSX.Element | null {
  const task = confirmedTask(repository, number)
  const linked = useLinkedTerminals(task)
  if (task === null) return null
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
          <StartAgentMenu task={task} />
          <LinkTerminalMenu task={task} />
        </span>
      </dd>
    </div>
  )
}
