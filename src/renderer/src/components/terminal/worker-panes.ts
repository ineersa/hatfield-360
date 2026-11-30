import { useAgentSessionStore } from '@/state/agent-session-store'
import { pinnedIn } from '@/state/pinned-sessions'
import { useTerminalStore } from '@/state/terminal-store'
import type { AgentWorkerRequest } from '../../../../shared/agent-api'
import { closeTerminal } from './terminal-tab-controllers'

/** Opens a worker an agent started in a tab of its own, behind the user's, or closes a worker's pane. */
export function receiveWorkerRequest(request: AgentWorkerRequest): void {
  if (request.kind === 'close') {
    // A session the user pinned is theirs to close: the lead is told it stays open.
    const pinned = pinnedIn(
      [request.terminalId],
      useAgentSessionStore.getState().sessions,
      useTerminalStore.getState().pinned
    )
    // A pane that is already gone counts as closed.
    if (pinned.length === 0) closeTerminal(request.terminalId, false)
    void window.desktop
      .answerWorkerClose(request.ticket, pinned.length === 0)
      .catch(() => undefined)
    return
  }
  useTerminalStore
    .getState()
    .openTerminal(
      request.cwd,
      { provider: request.provider, target: { worker: request.ticket } },
      true
    )
}
