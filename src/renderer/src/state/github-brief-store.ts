import { create } from 'zustand'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import { useSettingsStore } from '@/state/settings-store'
import type { BriefPoint, BriefPreview, BriefSelection } from '../../../shared/github-brief-api'
import {
  type BriefAgentSelection,
  briefAgentOf,
  briefBasis,
  briefEntries,
  sameBriefAgent
} from '../../../shared/github-brief'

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
  /** Everything the preview was taken from: it is sent only while all of it is unchanged. */
  consent: Consent | null
  /** The scope, filter and search the brief was asked for: whether it is out of date is judged with them. */
  request: BriefSelection | null
  /** Shows what a brief of the Needs you items on screen would send; sends nothing. */
  prepare: () => Promise<void>
  /** Sends what the confirmation shows, unless what it was taken from has changed. */
  send: () => Promise<void>
  /** Closes the brief, stopping one under way: its answer, if it comes, is dropped. */
  close: () => void
}

/**
 * What a preview was taken from: the window's queue as text (`queue`), and the chat agent selected
 * in Settings, compared in place so its launch profile is never copied into text.
 */
type Consent = { queue: string; agent: BriefAgentSelection }

const sameConsent = (a: Consent | null, b: Consent): boolean =>
  a !== null && a.queue === b.queue && sameBriefAgent(a.agent, b.agent)

/** Each brief asked for; an answer for an earlier one is dropped. */
let generation = 0

const CHANGED =
  'The queue, the GitHub account or the chat agent changed since the preview, so nothing was sent. Brief again to see what would be sent now.'

const MISMATCH =
  'What GitHub has for the account gh uses now isn’t what Needs you shows here, so nothing is shown or sent. Refresh, then Brief me again.'

const STALE =
  'What Needs you shows, or the chat agent in Settings, changed since the preview, so it can’t be sent. Brief again to see what would be sent now.'

/**
 * The window as a brief would take it now: the accounts and scope (`owner`), and everything a
 * preview depends on (`consent`): those, the filter and search, whether Needs you is open, its
 * items as sent, when they were read, and the selected chat agent's switch, profile, model and
 * effort (no other setting). Read from the stores, so it is never older than they are.
 */
function windowNow(): {
  owner: string
  consent: Consent
  visible: number
  request: BriefSelection
  basis: string
} {
  const { view, scope, filter, query, collapsed, now } = useGitHubAttentionStore.getState()
  const request = { scope, filter, query }
  const sources = view?.status === 'ready' ? view.sources : []
  const workspace = view?.status === 'ready' ? view.workspaceRepositories : []
  const owner = JSON.stringify([sources.map(({ account }) => account), scope])
  const open = query.trim() !== '' || !collapsed['needs-you']
  const entries = open ? briefEntries(sources, request, workspace, now).entries : []
  const basis = briefBasis(sources, entries)
  return {
    owner,
    consent: {
      queue: JSON.stringify([owner, filter, query, open, basis]),
      agent: briefAgentOf(useSettingsStore.getState().values)
    },
    visible: entries.length,
    request,
    basis
  }
}

const cancel = (): void => void window.desktop.cancelAttentionBrief().catch(() => undefined)

export const useGitHubBriefStore = create<GitHubBriefState>((set, get) => ({
  phase: { kind: 'closed' },
  owner: null,
  consent: null,
  request: null,
  prepare: async () => {
    get().close()
    const mine = ++generation
    const { owner, consent, visible, request, basis } = windowNow()
    if (visible === 0) {
      set({ phase: { kind: 'empty' }, owner, request })
      return
    }
    set({ phase: { kind: 'preparing' }, owner, consent, request })
    let result
    try {
      // Main briefs only the queue this window shows: it refuses any other.
      result = await window.desktop.previewAttentionBrief({ ...request, basis })
    } catch {
      if (mine === generation)
        set({ phase: { kind: 'failed', message: 'The brief couldn’t be prepared.' } })
      return
    }
    if (mine !== generation) return
    if (result.status === 'ready') {
      if (sameConsent(consent, windowNow().consent))
        set({ phase: { kind: 'confirm', preview: result.preview } })
      else stale()
    } else if (result.status === 'changed') {
      cancel()
      set({ phase: { kind: 'failed', message: MISMATCH }, consent: null })
    } else if (result.status === 'empty') set({ phase: { kind: 'empty' } })
    else set({ phase: { kind: 'failed', message: result.message } })
  },
  send: async () => {
    const { phase, consent } = get()
    if (phase.kind !== 'confirm') return
    if (!sameConsent(consent, windowNow().consent)) {
      stale()
      return
    }
    const mine = generation
    const { preview } = phase
    set({ phase: { kind: 'running', preview }, consent: null })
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
    if (phase.kind === 'preparing' || phase.kind === 'confirm' || phase.kind === 'running') cancel()
    set({ phase: { kind: 'closed' }, owner: null, consent: null })
  }
}))

/** A preview that no longer matches the window: main forgets it, and it can't be sent. */
function stale(): void {
  generation++
  cancel()
  useGitHubBriefStore.setState({ phase: { kind: 'failed', message: STALE }, consent: null })
}

/**
 * Checked on every change of the queue's view or of Settings, as it happens: Security, another
 * account or scope discards the brief, and any other change of what a preview was taken from voids it.
 */
function follow(): void {
  const { phase, owner, consent } = useGitHubBriefStore.getState()
  if (phase.kind === 'closed') return
  const now = windowNow()
  // Security shows Dependabot alerts, never briefed: a brief open or under way ends, for good.
  if (useGitHubAttentionStore.getState().security) useGitHubBriefStore.getState().close()
  else if (owner !== null && now.owner !== owner) useGitHubBriefStore.getState().close()
  else if (
    (phase.kind === 'preparing' || phase.kind === 'confirm') &&
    !sameConsent(consent, now.consent)
  )
    stale()
}

useGitHubAttentionStore.subscribe(follow)
useSettingsStore.subscribe(follow)
