import { useEffect } from 'react'
import { connectTerminalOutput } from '@/lib/terminal-output-router'
import { appCommandForKey, terminalCommandForKey } from '@/lib/keymap-match'
import { useKeymapStore } from '@/state/keymap-store'
import { useMemorySearchStore } from '@/state/memory-search-store'
import { editorViewShown } from '@/state/shell-layout-store'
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

/** A popup or dialog owns the keys, so the window's shortcuts must not act behind it. */
export function keysTakenByDialog(): boolean {
  // The Search Memory popup owns the keys: a pane must not close or split behind it.
  if (useMemorySearchStore.getState().project !== null) return true
  // So does any open dialog (Search Everywhere, Mailbox, confirmations).
  return Boolean(document.querySelector(OPEN_DIALOG))
}

/** Something keeps the keys from the window's shortcuts, so they must not act behind it. */
export function keysTakenElsewhere(): boolean {
  if (keysTakenByDialog()) return true
  // A panel that keeps its keys (Workspace Chat) has them, from the page or the menu.
  return Boolean(document.activeElement?.closest('[data-own-keys]'))
}

/**
 * Runs a Terminal menu command; false when it has nothing to act on. Commands on tabs and panes
 * act only on terminals on screen: a shortcut pressed in Settings must not close a hidden shell.
 */
export function runTerminalCommand(command: TerminalCommand): boolean {
  if (keysTakenElsewhere()) return false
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
      const keymap = useKeymapStore.getState().shell
      const command = terminalCommandForKey(event, keymap)
      // On Linux Reopen Closed Tab shares New Terminal's key; the editor has it while it is in view.
      if (editorViewShown() && appCommandForKey(event, keymap) === 'reopen-closed-tab') return
      if (!command || !runTerminalCommand(command)) return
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
