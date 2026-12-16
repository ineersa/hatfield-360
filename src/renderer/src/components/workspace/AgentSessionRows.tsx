import { focusActiveTerminal } from '@/components/terminal/use-terminal-commands'
import { AgentProviderIcon } from '@/components/icons/AgentProviderIcon'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { notify } from '@/state/notification-store'
import { cn } from '@/lib/class-names'
import {
  Activity,
  AlarmClock,
  Bell,
  BellOff,
  Check,
  Copy,
  MessageCircle,
  Folder,
  Mail,
  GitBranch,
  Network,
  Pin,
  PinOff,
  Repeat,
  SquareKanban,
  SquareTerminal,
  Unlink,
  Users,
  X
} from 'lucide-react'
import { useRef } from 'react'
import { AGENT_PROVIDERS, type AgentSession } from '../../../../shared/agent-api'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { useMailboxStore } from '@/state/mailbox-store'
import { isPinned } from '@/state/pinned-sessions'
import { pinKey } from '../../../../shared/pinned-session'
import { closeTerminal, selectTerminal } from '@/components/terminal/terminal-tab-controllers'
import { useTerminalStore } from '@/state/terminal-store'
import {
  linkOf,
  revealLinkedTask,
  unlinkTerminal,
  useTaskTerminalLinkStore
} from '@/state/task-terminal-link-store'
import { mainErrorMessage } from '@/lib/main-error-message'

export function useAgentSessions() {
  const sessions = useAgentSessionStore((state) => state.sessions)
  const error = useAgentSessionStore((state) => state.error)
  return { sessions, error }
}

function sessionDescription(session: AgentSession): string {
  if (session.process === 'unknown') return 'Process status unavailable'
  if (session.wait) return `Needs input: ${waitLabel(session)}`
  if (session.activity === 'working') return session.tool ? `Working · ${session.tool}` : 'Working'
  if (session.activity === 'idle') return isScheduled(session) ? 'Scheduled' : 'Idle'
  return 'Activity not reported'
}

function isScheduled(session: AgentSession): boolean {
  return session.process !== 'exited' && (session.schedules?.length ?? 0) > 0
}

function runTime(at: number): string {
  const when = new Date(at)
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return when.toDateString() === new Date().toDateString()
    ? time
    : `${when.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

function nextRun(session: AgentSession): number | null {
  const times = (session.schedules ?? []).flatMap(({ nextRunAt }) =>
    nextRunAt === null ? [] : [nextRunAt]
  )
  return times.length ? Math.min(...times) : null
}

function scheduleDetail(session: AgentSession): string[] {
  return (session.schedules ?? []).map(({ label, recurring, nextRunAt }) =>
    [
      `Schedule: ${label}`,
      recurring ? 'repeats' : 'runs once',
      nextRunAt === null ? 'next run unknown' : `next ${runTime(nextRunAt)}`
    ].join(', ')
  )
}

function waitLabel(session: AgentSession): string {
  return session.wait === 'external-input' ? 'external input' : (session.wait ?? '')
}

const outcomes = {
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  unknown: 'Outcome unknown'
} as const

export const statuses = {
  working: { icon: Activity, color: 'text-info', label: 'Working' },
  attention: { icon: MessageCircle, color: 'text-warning', label: 'Needs input' },
  idle: { icon: Check, color: 'text-success', label: 'Idle' },
  scheduled: { icon: AlarmClock, color: 'text-foreground', label: 'Scheduled' },
  stopped: { icon: X, color: 'text-error', label: 'Stopped' }
} as const

// A failed iteration of a pending schedule will run again, so the session isn't stopped.
function isStopped(session: AgentSession): boolean {
  return (
    session.process === 'exited' ||
    (session.activity === 'idle' &&
      !session.wait &&
      !isScheduled(session) &&
      (session.outcome === 'failed' || session.outcome === 'cancelled'))
  )
}

export type SessionFilter = Exclude<keyof typeof statuses, 'scheduled'>
export function matchesStatus(session: AgentSession, filter: SessionFilter): boolean {
  if (session.process === 'exited') return filter === 'stopped'
  switch (filter) {
    case 'attention':
      return session.wait !== null
    case 'working':
      return session.activity === 'working' && !session.wait
    case 'idle':
      return session.activity === 'idle' && !session.wait && !isStopped(session)
    default:
      return isStopped(session)
  }
}

/** The status a session row shows, or null while activity isn't reported. */
export function sessionState(session: AgentSession): keyof typeof statuses | null {
  if (isStopped(session)) return 'stopped'
  if (session.wait) return 'attention'
  if (session.activity === 'unknown') return null
  return session.activity === 'idle' && isScheduled(session) ? 'scheduled' : session.activity
}

// Written out so the stylesheet build finds each class.
const PEER_GROUP_COLORS = [
  'text-peer-group-1',
  'text-peer-group-2',
  'text-peer-group-3',
  'text-peer-group-4',
  'text-peer-group-5',
  'text-peer-group-6',
  'text-peer-group-7',
  'text-peer-group-8',
  'text-peer-group-9',
  'text-peer-group-10'
] as const

/** The colour a lead shares with its workers. */
export function peerGroupColor(session: AgentSession): string {
  const group = session.peer?.group
  return (
    (group === null || group === undefined ? undefined : PEER_GROUP_COLORS[group]) ??
    'text-muted-foreground'
  )
}

/** How a session relates to the other assistants: a worker names its lead, a lead counts its open workers. */
export function peerRelation(session: AgentSession, all: AgentSession[]): string | null {
  const peer = session.peer
  if (!peer) return null
  if (peer.worker)
    return peer.lead ? `${peer.name} · lead ${peer.lead}` : `${peer.name} · lead closed`
  const workers = all.filter((other) => other.peer?.worker && other.peer.lead === peer.name).length
  return workers ? `${peer.name} · ${workers} ${workers === 1 ? 'worker' : 'workers'}` : null
}

function activeTerminalId(state: ReturnType<typeof useTerminalStore.getState>): string | null {
  return state.activeTabId ? (state.paneByTab[state.activeTabId] ?? null) : null
}

export function agentSessionIdentity(
  session: Pick<AgentSession, 'provider' | 'providerSessionId' | 'title'>
) {
  const provider = AGENT_PROVIDERS[session.provider]
  const id = session.providerSessionId
  const identity = id
    ? session.provider === 'hatfield'
      ? `#${id}`
      : id.slice(0, 8)
    : 'ID not reported'
  const title = session.title?.trim()
  const displayName = title
    ? session.provider === 'hatfield' && id
      ? `${identity} — ${title}`
      : title
    : identity
  const providerIdentity = id
    ? `${provider} ${session.provider === 'hatfield' ? '#' : ''}${id}`
    : `${provider} · ID not reported`
  return { title, displayName, providerIdentity }
}

/** Where a session runs: its project's name and the branch of the working tree it is in. */
export type SessionLocation = { project: string; branch: string | null }

export function AgentSessionRows({
  sessions,
  location
}: {
  sessions: AgentSession[]
  /** Gives each row a line saying where it runs, for a list that mixes projects. */
  location?: (session: AgentSession) => SessionLocation
}): React.JSX.Element {
  const selected = useTerminalStore(activeTerminalId)
  const all = useAgentSessionStore((state) => state.sessions)
  const pinned = useTerminalStore((state) => state.pinned)
  const setPinned = useTerminalStore((state) => state.setPinned)
  const muted = useTerminalStore((state) => state.muted)
  const setMuted = useTerminalStore((state) => state.setMuted)
  const links = useTaskTerminalLinkStore((state) => state.links)
  const focusAfterMenu = useRef<string | null>(null)
  const afterMenu = useRef<(() => void) | null>(null)
  return (
    <>
      {sessions.map((session) => {
        const id = session.providerSessionId
        const { title, displayName, providerIdentity } = agentSessionIdentity(session)
        // The hatfield number is the row's handle, not its content, so it reads quieter than the title.
        const prefix = title && displayName !== title ? displayName.slice(0, -title.length) : null
        const state = sessionState(session)
        const status = state ? statuses[state] : null
        const next = state === 'scheduled' ? nextRun(session) : null
        const label = next === null ? status?.label : `${status?.label} · next ${runTime(next)}`
        const scheduleCount = session.schedules?.length ?? 0
        const repeatCount =
          state === 'scheduled' ? (scheduleCount > 1 ? scheduleCount : 0) : scheduleCount
        const relation = peerRelation(session, all)
        const place = location?.(session)
        const accessibleName = [providerIdentity, title, label, relation]
          .filter(Boolean)
          .join(' · ')
        const detail = [
          providerIdentity,
          title,
          state === 'stopped' ? 'Stopped' : sessionDescription(session),
          session.outcome &&
            `Last ${session.trigger === 'schedule' ? 'scheduled run' : 'foreground response'}: ${outcomes[session.outcome].toLowerCase()}`,
          ...scheduleDetail(session),
          session.runningChildren !== null && `Active agents: ${session.runningChildren}`,
          session.runningScripts !== null && `Background scripts: ${session.runningScripts}`,
          session.worktree && session.worktree !== session.cwd && `Worktree: ${session.worktree}`,
          session.cwd,
          place?.branch && `Branch: ${place.branch}`,
          relation ?? (session.peer && `Peer name: ${session.peer.name}`)
        ]
          .filter(Boolean)
          .join(' · ')
        const current = selected === session.terminalId
        const key = session.process === 'running' ? pinKey(session) : null
        const sessionPinned = isPinned(session, pinned)
        const sessionMuted = key !== null && muted.includes(key)
        const go = () => {
          if (selectTerminal(session.terminalId)) return true
          notify({ severity: 'warning', title: 'Terminal is no longer available' })
          return false
        }
        return (
          <li key={session.id}>
            <ContextMenu>
              <Tooltip>
                <ContextMenuTrigger asChild>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={accessibleName}
                      aria-description={detail}
                      aria-current={current || undefined}
                      onClick={go}
                      className={cn(
                        'type-tree-row flex w-full min-w-0 items-center gap-2 rounded-component px-2 py-1 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                        current && 'bg-selection-inactive hover:bg-selection-inactive'
                      )}
                    >
                      <AgentProviderIcon
                        provider={session.provider}
                        className="size-session-icon"
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate">
                            {prefix ? (
                              <>
                                <span className="text-muted-foreground">{prefix}</span>
                                {title}
                              </>
                            ) : (
                              displayName
                            )}
                          </span>
                        </span>
                        {/* Always present, so a row keeps its height when the status arrives. */}
                        <span className="type-hint flex min-w-0 items-center gap-2.5 text-muted-foreground">
                          {status ? (
                            <span className={cn('flex min-w-0 items-center gap-1', status.color)}>
                              <status.icon className="size-3.5 shrink-0" aria-hidden />
                              <span className="truncate">{label}</span>
                            </span>
                          ) : (
                            <span className="truncate">
                              {session.providerSessionId === null && session.process === 'running'
                                ? 'No session yet'
                                : sessionDescription(session)}
                            </span>
                          )}
                          {sessionMuted ? (
                            <BellOff role="img" aria-label="Muted" className="size-3.5 shrink-0" />
                          ) : null}
                          {repeatCount ? (
                            <span className="flex shrink-0 items-center gap-0.5">
                              <Repeat role="img" aria-label="Schedules" className="size-3.5" />
                              {repeatCount}
                            </span>
                          ) : null}
                          {session.runningChildren ? (
                            <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
                              <Users className="size-3.5" />
                              {session.runningChildren}
                            </span>
                          ) : null}
                          {session.runningScripts ? (
                            <span className="flex shrink-0 items-center gap-0.5">
                              <SquareTerminal
                                role="img"
                                aria-label="Background scripts"
                                className="size-3.5"
                              />
                              {session.runningScripts}
                            </span>
                          ) : null}
                        </span>
                        {relation ? (
                          <span
                            className={cn(
                              'type-hint flex min-w-0 items-center gap-1',
                              peerGroupColor(session)
                            )}
                          >
                            <Network className="size-3.5 shrink-0" aria-hidden />
                            <span className="truncate">{relation}</span>
                          </span>
                        ) : null}
                        {place ? (
                          <span className="type-hint flex min-w-0 items-center gap-1 text-muted-foreground">
                            <Folder className="size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 truncate">{place.project}</span>
                            {place.branch ? (
                              <>
                                <GitBranch className="ml-1.5 size-3.5 shrink-0" aria-hidden />
                                <span className="min-w-0 truncate">{place.branch}</span>
                              </>
                            ) : null}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </TooltipTrigger>
                </ContextMenuTrigger>
                <TooltipContent className="max-w-72 break-words">{detail}</TooltipContent>
              </Tooltip>
              <ContextMenuContent
                onCloseAutoFocus={(event) => {
                  const action = afterMenu.current
                  if (action) {
                    // Run once the menu has let go of focus: a confirmation keeps it, and a pinned
                    // row moving to its section doesn't take the menu's trigger with it first.
                    afterMenu.current = null
                    event.preventDefault()
                    action()
                    return
                  }
                  if (focusAfterMenu.current !== session.id) return
                  focusAfterMenu.current = null
                  event.preventDefault()
                  setTimeout(focusActiveTerminal, 0)
                }}
              >
                <ContextMenuItem
                  onSelect={() => {
                    if (go()) focusAfterMenu.current = session.id
                  }}
                >
                  <SquareTerminal aria-hidden />
                  Go to terminal
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={key === null}
                  onSelect={() => {
                    afterMenu.current = () => {
                      if (key) setPinned(key, !sessionPinned)
                    }
                  }}
                >
                  {sessionPinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
                  {sessionPinned ? 'Unpin Session' : 'Pin Session'}
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={key === null}
                  onSelect={() => {
                    if (key) setMuted(key, !sessionMuted)
                  }}
                >
                  {sessionMuted ? <Bell aria-hidden /> : <BellOff aria-hidden />}
                  {sessionMuted ? 'Unmute' : 'Mute'}
                </ContextMenuItem>
                {session.mailbox ? (
                  <ContextMenuItem
                    onSelect={() => {
                      const name = session.mailbox
                      afterMenu.current = () => {
                        if (name) useMailboxStore.getState().openFromMenu(name)
                      }
                    }}
                  >
                    <Mail aria-hidden />
                    Mailbox
                  </ContextMenuItem>
                ) : null}
                {id ? (
                  <ContextMenuItem
                    onSelect={() =>
                      void window.desktop.writeTerminalClipboard(id).catch((error: unknown) =>
                        notify({
                          severity: 'error',
                          title: 'Could not copy session ID',
                          body: mainErrorMessage(error)
                        })
                      )
                    }
                  >
                    <Copy aria-hidden />
                    Copy session ID
                  </ContextMenuItem>
                ) : null}
                {linkOf(links, session.terminalId) === undefined ? null : (
                  <>
                    <ContextMenuItem
                      onSelect={() => {
                        afterMenu.current = () => revealLinkedTask(session.terminalId)
                      }}
                    >
                      <SquareKanban aria-hidden />
                      Open linked task
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => unlinkTerminal(session.terminalId)}>
                      <Unlink aria-hidden />
                      Unlink task
                    </ContextMenuItem>
                  </>
                )}
                <ContextMenuItem
                  onSelect={() => {
                    afterMenu.current = () => {
                      if (!closeTerminal(session.terminalId))
                        notify({ severity: 'warning', title: 'Terminal is no longer available' })
                    }
                  }}
                >
                  <X aria-hidden />
                  Close terminal
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          </li>
        )
      })}
    </>
  )
}
