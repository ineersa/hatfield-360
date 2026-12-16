import { useShellLayoutStore } from '@/state/shell-layout-store'
import { useTerminalStore } from '@/state/terminal-store'
import type { AgentLaunch, AgentProvider, SandboxKey } from '../../../../shared/agent-api'
import type { TerminalCommand } from '../../../../shared/terminal-api'

/** Pane commands for one tab's panes; menu items and shortcuts reach the active tab through this. */
export type TerminalTabController = {
  run: (command: Exclude<TerminalCommand, 'new-terminal' | 'next-tab' | 'previous-tab'>) => void
  hasTerminal: (id: string) => boolean
  /** Whether one of the tab's panes runs the terminal and its program hasn't ended. */
  isLive: (id: string) => boolean
  /** Closes the pane; `ask` first confirms closing a pinned session. */
  closeTerminal: (id: string, ask: boolean) => boolean
  selectTerminal: (id: string) => boolean
  selectPendingConversation: (keys: ReadonlySet<string>, reported: Set<string>) => boolean
  splitConversation: (agent: AgentLaunch, cwd: string | null) => boolean
  launchSplit: (provider: AgentProvider, sandbox?: SandboxKey) => void
  focus: () => void
  /** The folder the active pane was opened in; a split can belong to another project than its tab. */
  activeCwd: () => string | null
  /** Whether the tab's panes are on screen (its tab is active and no other page covers them). */
  isShown: () => boolean
}

export const terminalTabControllers = new Map<string, TerminalTabController>()

export function selectTerminal(id: string): boolean {
  for (const [tabId, controller] of terminalTabControllers) {
    if (!controller.selectTerminal(id)) continue
    useTerminalStore.getState().activateTab(tabId)
    useShellLayoutStore.getState().showAgents()
    return true
  }
  return false
}

/** Whether a pane of this window runs the terminal and its program hasn't ended. */
export function isTerminalLive(id: string): boolean {
  for (const controller of terminalTabControllers.values()) if (controller.isLive(id)) return true
  return false
}

export function isTerminalShown(id: string): boolean {
  const { activeTabId } = useTerminalStore.getState()
  const { activeView, settingsOpen } = useShellLayoutStore.getState()
  if (!activeTabId || activeView !== 'agents' || settingsOpen) return false
  const controller = terminalTabControllers.get(activeTabId)
  return controller?.isShown() === true && controller.hasTerminal(id)
}

export function closeTerminal(id: string, ask = true): boolean {
  for (const controller of terminalTabControllers.values()) {
    if (controller.closeTerminal(id, ask)) return true
  }
  return false
}
