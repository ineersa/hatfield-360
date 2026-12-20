import { SquareTerminal } from 'lucide-react'
import { AgentProviderIcon } from '@/components/icons/AgentProviderIcon'
import {
  agentSessionIdentity,
  sessionState,
  statuses
} from '@/components/workspace/AgentSessionRows'
import { cn } from '@/lib/class-names'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { pinnedTabIds, stripOrder } from '@/state/pinned-sessions'
import { useTerminalStore } from '@/state/terminal-store'
import { AGENT_PROVIDERS, type AgentSession } from '../../../../shared/agent-api'
import { isTerminalLive } from './terminal-tab-controllers'
import { terminalPlaces } from '../tasks/terminal-places'

/** A terminal of this window, as a person tells it apart: its agent, its tab and its pane. */
export type TerminalPlace = {
  terminalId: string
  name: string
  place: string
  /** The agent's live record; none for a shell or an agent that hasn't reported. */
  session: AgentSession | undefined
}

/** This window's terminals in strip order, and each one's place told apart from the others'. */
export function useTerminalPlaces(): {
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
export function TerminalState({ terminal }: { terminal: TerminalPlace }): React.JSX.Element {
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

export const stateText = (terminal: TerminalPlace): string => {
  const state = terminal.session ? sessionState(terminal.session) : null
  return [terminal.name, state === null ? null : statuses[state].label].filter(Boolean).join(', ')
}

/**
 * The terminals a Link terminal menu offers, as they are when it opens: those live in this window,
 * in strip order, without those `excluded` (already linked there).
 */
export function liveTerminalChoices(
  order: readonly string[],
  placeOf: (terminalId: string) => TerminalPlace | undefined,
  excluded: (terminalId: string) => boolean
): TerminalPlace[] {
  return order.flatMap((terminalId) =>
    isTerminalLive(terminalId) && !excluded(terminalId) ? (placeOf(terminalId) ?? []) : []
  )
}
