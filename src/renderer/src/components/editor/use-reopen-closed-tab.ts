import { useEffect } from 'react'
import { keysTakenElsewhere } from '@/components/terminal/use-terminal-commands'
import { appCommandForKey } from '@/lib/keymap-match'
import { useEditorTabStore } from '@/state/editor-tab-store'
import { useKeymapStore } from '@/state/keymap-store'
import { notify } from '@/state/notification-store'
import { editorViewShown } from '@/state/shell-layout-store'
import { fileName } from './editor-tab-labels'

/** Reopens the latest closed tab whose file is still there, passing over deleted ones. */
async function reopenClosedTab(): Promise<void> {
  const deleted: string[] = []
  for (;;) {
    const closed = useEditorTabStore.getState().recentlyClosed[0]
    if (!closed) break
    // A file that can't be read for another reason opens, and its tab says why.
    const file = await window.desktop.readTextFile(closed.path).catch(() => null)
    const missing = file?.kind === 'missing'
    useEditorTabStore.getState().takeClosed(closed, !missing)
    if (!missing) return
    deleted.push(fileName(closed.path))
  }
  if (deleted.length > 0) {
    notify({
      severity: 'info',
      title: 'No closed tab to reopen',
      body: `Deleted since they were closed: ${deleted.join(', ')}.`
    })
  }
}

/** Presses are handled one after another, so quick ones each bring back a tab of their own. */
let reopening: Promise<void> = Promise.resolve()

/** Reopen Closed Tab's key, while the editor's view is on screen, with or without tabs open. */
export function useReopenClosedTab(): void {
  useEffect(() => {
    // Bubble phase, after the editor and other controls had the key, as the editor tabs' keys are.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !editorViewShown() || keysTakenElsewhere()) return
      if (appCommandForKey(event, useKeymapStore.getState().shell) !== 'reopen-closed-tab') return
      event.preventDefault()
      reopening = reopening
        .then(reopenClosedTab)
        .catch((error: unknown) => console.error('Reopening a closed tab failed:', error))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
