import { useEffect } from 'react'
import { keysTakenByDialog } from '@/components/terminal/use-terminal-commands'
import { appCommandForKey } from '@/lib/keymap-match'
import { useChatStore } from '@/state/chat-store'
import { useKeymapStore } from '@/state/keymap-store'
import { useNotificationStore } from '@/state/notification-store'
import { chatHasFocus, returnFocusFromChat } from './chat-focus'

/**
 * The chat's events from main, and its keys from anywhere in the window: Toggle Chat
 * (Ctrl/Cmd+Shift+L) shows and focuses the chat, or hides it when it has the keys; New Chat
 * (Ctrl/Cmd+Alt+Shift+L) starts over.
 */
export function useChatShortcut(): void {
  useEffect(() => useChatStore.getState().connect(), [])
  useEffect(() => {
    // Capture, before a focused terminal or the editor takes the key.
    const onKeyDown = (event: KeyboardEvent): void => {
      const command = appCommandForKey(event, useKeymapStore.getState().shell)
      if (command !== 'toggle-chat' && command !== 'new-chat') return
      if (keysTakenByDialog()) return
      event.preventDefault()
      event.stopPropagation()
      const chat = useChatStore.getState()
      if (command === 'new-chat') chat.requestNewChat()
      else if (
        chat.open &&
        chat.visible &&
        !useNotificationStore.getState().panelOpen &&
        chatHasFocus()
      ) {
        returnFocusFromChat()
        chat.hide()
      } else chat.show()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
