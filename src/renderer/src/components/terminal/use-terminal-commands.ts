import { useEffect } from 'react'
import { connectTerminalOutput } from '@/lib/terminal-output-router'
import { terminalCommandForKey } from '@/lib/keymap-match'
import { useKeymapStore } from '@/state/keymap-store'
import { useMemorySearchStore } from '@/state/memory-search-store'
import { useTerminalStore } from '@/state/terminal-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import type { TerminalCommand } from '../../../../shared/terminal-api'
import { terminalTabControllers } from './terminal-tab-controllers'

/** Gives the keys to the active tab's focused pane, if the terminals are on screen. */
export function focusActiveTerminal(): void {
  const { activeTabId } = useTerminalStore.getState()
  const controller = activeTabId ? terminalTabControllers.get(activeTabId) : undefined
  if (controller?.isShown()) controller.focus()
}

const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

/**
 * Runs a Terminal menu command; false when it has nothing to act on. Commands on tabs and panes
 * act only on terminals on screen: a shortcut pressed in Settings must not close a hidden shell.
 */
export function runTerminalCommand(command: TerminalCommand): boolean {
  // The Search Memory popup owns the keys: a pane must not close or split behind it.
  if (useMemorySearchStore.getState().project !== null) return false
  // So does any open dialog (Search Everywhere, Mailbox, confirmations).
  if (document.querySelector(OPEN_DIALOG)) return false
  const { tabs, activeTabId, openTerminal, cycleTab } = useTerminalStore.getState()
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const controller = activeTab ? terminalTabControllers.get(activeTab.id) : undefined
  const shown = controller?.isShown() ?? false
  switch (command) {
    case 'new-terminal': {
      const firstFolder = useWorkspaceStore
        .getState()
        .workspace?.folders.find((folder) => !folder.missing)
      openTerminal(
        activeTab ? (controller?.activeCwd() ?? activeTab.cwd) : (firstFolder?.path ?? null)
      )
      return true
    }
    case 'next-tab':
    case 'previous-tab':
      if (!shown) return false
      cycleTab(command === 'next-tab' ? 1 : -1)
      return true
    default:
      if (!controller || !shown) return false
      controller.run(command)
      return true
  }
}

/** Terminal menu items from main, and the same shortcuts pressed while the page has the keys. */
export function useTerminalCommands(): void {
  useEffect(() => {
    connectTerminalOutput()
    const unsubscribe = window.desktop.subscribeTerminalCommand((command) => {
      runTerminalCommand(command)
    })
    // Capture phase, before xterm turns the keys into input for the shell.
    const onKeyDown = (event: KeyboardEvent): void => {
      const command = terminalCommandForKey(event, useKeymapStore.getState().shell)
      if (!command) return
      // A panel that keeps its keys (Workspace Chat) gets them; macOS's menu must not run them either.
      if (event.target instanceof Element && event.target.closest('[data-own-keys]')) {
        event.preventDefault()
        return
      }
      if (!runTerminalCommand(command)) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])
}
