import { create } from 'zustand'
import { countedNoun } from '@/lib/counted-noun'
import { mainErrorMessage } from '@/lib/main-error-message'
import { hunkTerminalOf } from './hunk-tab-store'
import { notify } from './notification-store'

type HunkQuestionsState = {
  /** Tabs whose questions an agent is answering. */
  answering: ReadonlySet<string>
  /** Tabs whose session ID was just copied, for the bar to say so. */
  copied: ReadonlySet<string>
  /** Has an agent answer the `?` notes in the tab's selected hunk; the answers land in hunk. */
  askAgent: (tabId: string) => Promise<void>
  /** Puts the tab's hunk session ID on the clipboard, for an agent already on the code. */
  copySessionId: (tabId: string) => Promise<void>
}

const plus = (set: ReadonlySet<string>, id: string) => new Set([...set, id])
const minus = (set: ReadonlySet<string>, id: string) =>
  new Set([...set].filter((each) => each !== id))

/** How long the bar says "Copied". */
const COPIED_MS = 1500

export const useHunkQuestionsStore = create<HunkQuestionsState>((set, get) => ({
  answering: new Set(),
  copied: new Set(),
  askAgent: async (tabId) => {
    const terminalId = hunkTerminalOf(tabId)
    if (terminalId === undefined || get().answering.has(tabId)) return
    set((state) => ({ answering: plus(state.answering, tabId) }))
    try {
      const answers = await window.desktop.answerHunkQuestions(terminalId)
      if (answers.status === 'none')
        notify({ severity: 'info', title: 'Nothing to ask', body: `${answers.reason}.` })
      else if (answers.status === 'failed')
        notify({ severity: 'error', title: "Couldn't answer", body: answers.message })
      else if (answers.count < answers.asked)
        notify({
          severity: 'warning',
          title: `Answered ${answers.count} of ${countedNoun(answers.asked, 'question')}`,
          body: 'The rest are still open in hunk: Ask Agent again to retry them.'
        })
    } catch (error) {
      notify({ severity: 'error', title: "Couldn't answer", body: mainErrorMessage(error) })
    } finally {
      set((state) => ({ answering: minus(state.answering, tabId) }))
    }
  },
  copySessionId: async (tabId) => {
    const terminalId = hunkTerminalOf(tabId)
    if (terminalId === undefined) return
    try {
      const view = await window.desktop.hunkSession(terminalId)
      if (view.session === null) {
        notify({ severity: 'info', title: 'Nothing to copy', body: 'hunk has no session yet.' })
        return
      }
      await window.desktop.writeTerminalClipboard(view.session)
      set((state) => ({ copied: plus(state.copied, tabId) }))
      window.setTimeout(() => set((state) => ({ copied: minus(state.copied, tabId) })), COPIED_MS)
    } catch (error) {
      notify({ severity: 'error', title: "Couldn't copy", body: mainErrorMessage(error) })
    }
  }
}))
