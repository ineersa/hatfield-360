import { isTerminalShown, selectTerminal } from '@/components/terminal/terminal-tab-controllers'
import { focusActiveTerminal } from '@/components/terminal/use-terminal-commands'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { notify } from '@/state/notification-store'
import { useTerminalStore } from '@/state/terminal-store'
import { waitingCycle } from '@/state/waiting-agents'

/** Shows the next unmuted agent waiting for input in the Agents view and gives its pane the keys. */
export function jumpToNextWaitingAgent(): void {
  const { activeTabId, paneByTab, muted } = useTerminalStore.getState()
  const active = activeTabId ? (paneByTab[activeTabId] ?? null) : null
  const current = active !== null && isTerminalShown(active) ? active : null
  const cycle = waitingCycle(useAgentSessionStore.getState().sessions, muted, current)
  if (cycle.length === 0) return
  // A pane that is gone is passed over, so it can't hold up the others.
  if (!cycle.some((session) => selectTerminal(session.terminalId))) {
    notify({ severity: 'warning', title: 'Terminal is no longer available' })
    return
  }
  // Once the Agents view is back on screen.
  setTimeout(focusActiveTerminal, 0)
}
