import { useEffect } from 'react'
import { appCommandForKey } from '@/lib/keymap-match'
import { useHunkQuestionsStore } from '@/state/hunk-questions-store'
import { useKeymapStore } from '@/state/keymap-store'

/**
 * Ask Agent's and Copy Session ID's keys while a hunk tab is shown, also with hunk focused, which
 * must not receive them. Elsewhere the keys go on as usual.
 */
export function useHunkShortcuts(tabId: string | null): void {
  useEffect(() => {
    if (tabId === null) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      const command = appCommandForKey(event, useKeymapStore.getState().shell)
      if (command !== 'hunk-ask-agent' && command !== 'hunk-copy-session-id') return
      event.preventDefault()
      event.stopPropagation()
      const questions = useHunkQuestionsStore.getState()
      void (command === 'hunk-ask-agent'
        ? questions.askAgent(tabId)
        : questions.copySessionId(tabId))
    }
    // Capture, so the key is stopped before hunk's terminal sees it.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [tabId])
}
