import { useTerminalStore } from '@/state/terminal-store'
import type { AgentWorkerRequest } from '../../../../shared/agent-api'
import { closeTerminal } from './terminal-tab-controllers'

/** Opens a worker an agent started in a tab of its own, behind the user's, or closes a worker's pane. */
export function receiveWorkerRequest(request: AgentWorkerRequest): void {
  if (request.kind === 'close') {
    closeTerminal(request.terminalId)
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
