import { useEffect } from 'react'
import { keysTakenElsewhere } from '@/components/terminal/use-terminal-commands'
import { jumpToNextWaitingAgent } from '@/components/workspace/jump-to-waiting-agent'
import { appCommandForKey } from '@/lib/keymap-match'
import { useKeymapStore } from '@/state/keymap-store'
import { useNotificationStore } from '@/state/notification-store'
import { useShellLayoutStore } from '@/state/shell-layout-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { openWorkspaceSwitcher } from './WorkspaceSwitcher'

const OPEN_MENU = '[role="menu"][data-state="open"]'

/**
 * The keys that switch views, hide or show the side panel, toggle Notifications, jump to a waiting
 * agent and open the Workspace Switcher, from anywhere.
 */
export function useViewShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const command = appCommandForKey(event, useKeymapStore.getState().shell)
      const layout = useShellLayoutStore.getState()
      if (command === 'show-agents') layout.activateView('agents')
      else if (command === 'show-files') layout.activateView('files')
      else if (command === 'show-git') layout.activateView('git')
      else if (command === 'toggle-side-panel') {
        if (layout.settingsOpen || layout.panels[layout.activeView].collapsed) {
          layout.showPanel(layout.activeView)
        } else layout.hidePanel(layout.activeView)
      } else if (command === 'toggle-notifications') useNotificationStore.getState().togglePanel()
      else if (command === 'switch-workspace' && useWorkspaceStore.getState().switcherOpen)
        useWorkspaceStore.getState().setSwitcherOpen(false)
      else if (
        (command === 'next-waiting-agent' || command === 'switch-workspace') &&
        !keysTakenElsewhere() &&
        // An open menu keeps the keys; acting behind it would leave it over the change.
        !document.querySelector(OPEN_MENU)
      ) {
        if (command === 'next-waiting-agent') jumpToNextWaitingAgent()
        else openWorkspaceSwitcher()
      } else return
      event.preventDefault()
      event.stopPropagation()
    }
    // Capture, so the key is stopped before a terminal or the editor sees it.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
