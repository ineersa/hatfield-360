import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { runningHunkTabs } from './hunk-tab-store'

/** Lines of a file a note is about, as the editor numbers them. */
type NoteLines = { from: number; to: number }

/** Add Review Note's dialog: what it's on, and how sending it went. */
export type ReviewNoteDraft = {
  /** Tells this draft from a later one, which a slow send mustn't touch. */
  id: number
  path: string
  lines: NoteLines
  status:
    | { kind: 'writing' }
    | { kind: 'sending' }
    /** No open hunk tab has the file in its diff. */
    | { kind: 'no-session' }
    | { kind: 'failed'; reason: string }
}

type ReviewNoteState = {
  draft: ReviewNoteDraft | null
  /** Bumped when a note is added, so the editor shows it. */
  added: number
  start: (path: string, lines: NoteLines) => void
  cancel: () => void
  send: (text: string) => Promise<void>
}

let drafts = 0

export const useReviewNoteStore = create<ReviewNoteState>((set, get) => ({
  draft: null,
  added: 0,
  start: (path, lines) =>
    set({ draft: { id: (drafts += 1), path, lines, status: { kind: 'writing' } } }),
  cancel: () => set({ draft: null }),
  send: async (text) => {
    const draft = get().draft
    // Sent once: a second Enter while it goes would add the note twice.
    if (!draft || draft.status.kind === 'sending' || text.trim() === '') return
    const update = (status: ReviewNoteDraft['status']): void =>
      set((state) => (state.draft?.id === draft.id ? { draft: { ...draft, status } } : {}))
    update({ kind: 'sending' })
    try {
      const result = await window.desktop.addHunkNote(
        draft.path,
        draft.lines,
        text,
        runningHunkTabs().map((tab) => tab.terminalId)
      )
      if (result.status === 'added') {
        set((state) => ({
          draft: state.draft?.id === draft.id ? null : state.draft,
          added: state.added + 1
        }))
        return
      }
      update(
        result.status === 'no-session'
          ? { kind: 'no-session' }
          : { kind: 'failed', reason: result.reason }
      )
    } catch (error) {
      update({ kind: 'failed', reason: mainErrorMessage(error) })
    }
  }
}))
