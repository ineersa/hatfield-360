import { create } from 'zustand'
import type { BriefPoint, BriefPreview, BriefRequest } from '../../../shared/github-brief-api'

export type BriefPhase =
  | { kind: 'closed' }
  | { kind: 'preparing' }
  /** What would be sent, waiting for the user to send it or not. */
  | { kind: 'confirm'; preview: BriefPreview }
  | { kind: 'empty' }
  | { kind: 'running'; preview: BriefPreview }
  | { kind: 'done'; preview: BriefPreview; points: BriefPoint[] }
  | { kind: 'failed'; message: string }

type GitHubBriefState = {
  phase: BriefPhase
  /** The accounts and scope the brief was asked for; another one discards it. */
  owner: string | null
  /** The search the brief was asked for: whether it is out of date is judged with it. */
  query: string
  /**
   * Shows what a brief of the request would send; sends nothing. With no Needs you item on screen
   * (`visible`), main isn't asked.
   */
  prepare: (request: BriefRequest, owner: string, visible: number) => Promise<void>
  /** Sends what the confirmation shows. */
  send: () => Promise<void>
  /** Closes the brief, stopping one under way: its answer, if it comes, is dropped. */
  close: () => void
}

/** Each brief asked for; an answer for an earlier one is dropped. */
let generation = 0

const CHANGED =
  'The queue, the GitHub account or the chat agent changed since the preview, so nothing was sent. Brief again to see what would be sent now.'

export const useGitHubBriefStore = create<GitHubBriefState>((set, get) => ({
  phase: { kind: 'closed' },
  owner: null,
  query: '',
  prepare: async (request, owner, visible) => {
    get().close()
    const mine = ++generation
    if (visible === 0) {
      set({ phase: { kind: 'empty' }, owner, query: request.query })
      return
    }
    set({ phase: { kind: 'preparing' }, owner, query: request.query })
    let result
    try {
      result = await window.desktop.previewAttentionBrief(request)
    } catch {
      if (mine === generation)
        set({ phase: { kind: 'failed', message: 'The brief couldn’t be prepared.' } })
      return
    }
    if (mine !== generation) return
    if (result.status === 'ready') set({ phase: { kind: 'confirm', preview: result.preview } })
    else if (result.status === 'empty') set({ phase: { kind: 'empty' } })
    else set({ phase: { kind: 'failed', message: result.message } })
  },
  send: async () => {
    const { phase } = get()
    if (phase.kind !== 'confirm') return
    const mine = generation
    const { preview } = phase
    set({ phase: { kind: 'running', preview } })
    let result
    try {
      result = await window.desktop.runAttentionBrief(preview.previewId)
    } catch {
      if (mine === generation)
        set({ phase: { kind: 'failed', message: 'The brief couldn’t be written.' } })
      return
    }
    if (mine !== generation) return
    if (result.status === 'done') set({ phase: { kind: 'done', preview, points: result.points } })
    else if (result.status === 'cancelled') set({ phase: { kind: 'closed' }, owner: null })
    else
      set({
        phase: {
          kind: 'failed',
          message: result.status === 'changed' ? CHANGED : result.message
        }
      })
  },
  close: () => {
    const { phase } = get()
    generation++
    if (phase.kind === 'preparing' || phase.kind === 'confirm' || phase.kind === 'running')
      void window.desktop.cancelAttentionBrief().catch(() => undefined)
    set({ phase: { kind: 'closed' }, owner: null })
  }
}))
