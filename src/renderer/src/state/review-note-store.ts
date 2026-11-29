import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { runningHunkTabs, useHunkTabStore } from './hunk-tab-store'
import { useSourceControlStore } from './source-control-store'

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
    /** No hunk tab has a session for the file; `review` is its repository, when Review can start there. */
    | { kind: 'no-session'; review: { root: string; name: string } | null }
    | { kind: 'review-starting' }
    | { kind: 'failed'; reason: string }
}

type ReviewNoteState = {
  draft: ReviewNoteDraft | null
  /** Bumped when a note is added, so the editor shows it. */
  added: number
  start: (path: string, lines: NoteLines) => void
  cancel: () => void
  send: (text: string) => Promise<void>
  /** Starts Review (`hunk diff --watch`) for the file's repository; the note waits for it. */
  startReview: () => void
}

/** The git working tree holding the file: the innermost, as a worktree may sit inside a project. */
async function repositoryOf(path: string): Promise<{ root: string; name: string } | null> {
  // Read until the Git view has been shown once.
  if (useSourceControlStore.getState().groups === null)
    await useSourceControlStore.getState().refresh()
  const groups = useSourceControlStore.getState().groups ?? []
  const holding = groups.filter(
    (group) =>
      group.status === 'git' &&
      (path.startsWith(`${group.root}/`) || path.startsWith(`${group.root}\\`))
  )
  const innermost = holding.toSorted((a, b) => b.root.length - a.root.length)[0]
  return innermost ? { root: innermost.root, name: innermost.name } : null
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
    if (!draft || text.trim() === '') return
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
          ? { kind: 'no-session', review: await repositoryOf(draft.path) }
          : { kind: 'failed', reason: result.reason }
      )
    } catch (error) {
      update({ kind: 'failed', reason: mainErrorMessage(error) })
    }
  },
  startReview: () => {
    const draft = get().draft
    if (draft?.status.kind !== 'no-session' || draft.status.review === null) return
    const { root, name } = draft.status.review
    useHunkTabStore.getState().open('review', root, name)
    set({ draft: { ...draft, status: { kind: 'review-starting' } } })
  }
}))
