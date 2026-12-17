import { create } from 'zustand'
import type { GitHubAccount } from '../../../shared/github-attention-api'
import type {
  ActionsGap,
  ActionsJobs,
  ActionsListing,
  ActionsRun
} from '../../../shared/repository-actions-api'

type Refused = Extract<ActionsListing, { status: 'refused' | 'problem' }>

/** The open repository's runs as this page has read them: nothing is kept once it closes. */
export type ActionsView =
  | { status: 'reading' }
  /** A call to main that failed: its words aren't shown. */
  | { status: 'error' }
  | Refused
  | {
      status: 'ready'
      listing: number
      repository: string
      runs: ActionsRun[]
      total: number
      pages: number
      more: boolean
      gaps: ActionsGap[]
      readAt: string
    }

export type JobsView =
  | { status: 'reading' }
  | { status: 'error' }
  | Exclude<ActionsJobs, { status: 'refused' | 'problem' }>

/** The runs shown: every run, those that failed, those not finished, cancelled or passed ones. */
export type RunFilter = 'all' | 'failed' | 'active' | 'cancelled' | 'passed'

type RepositoryActionsState = {
  /** The repository the runs are of, by `host/owner/repo`; null while none is open. */
  key: string | null
  view: ActionsView | null
  loadingMore: boolean
  /** Jobs read by run id, of the attempt listed. */
  jobs: Record<number, JobsView>
  expanded: number | null
  filter: RunFilter
  /** A workflow's or ref's name, or null for any. */
  workflow: string | null
  ref: string | null
  /** Starts a listing of the repository's runs: on opening its Actions, and on Refresh. */
  open: (key: string, account: GitHubAccount, repository: string) => Promise<void>
  more: () => Promise<void>
  /** Shows or hides a run's jobs, reading them the first time. */
  toggle: (run: ActionsRun) => Promise<void>
  close: () => void
  setFilter: (change: Partial<Pick<RepositoryActionsState, 'filter' | 'workflow' | 'ref'>>) => void
}

/** Each listing this page starts; an answer for an earlier one is dropped. */
let opened = 0

const CLEARED = {
  key: null,
  view: null,
  loadingMore: false,
  jobs: {},
  expanded: null,
  filter: 'all',
  workflow: null,
  ref: null
} as const

/** Tells main the listing is done with; it keeps nothing of one a newer listing replaced. */
const forget = (listing: number): void =>
  void window.desktop.closeActionsRuns(listing).catch(() => undefined)

/** The runs listed, a run listed again (at a newer attempt) in place of its earlier one. */
function merged(runs: readonly ActionsRun[], page: readonly ActionsRun[]): ActionsRun[] {
  const replaced = new Map(page.map((run) => [run.id, run]))
  const known = new Set(runs.map((run) => run.id))
  return [
    ...runs.map((run) => replaced.get(run.id) ?? run),
    ...page.filter((run) => !known.has(run.id))
  ]
}

export const useRepositoryActionsStore = create<RepositoryActionsState>((set, get) => {
  /** A listing that ended (a refusal, a failure): nothing of it stays. */
  const ended = (view: ActionsView): void =>
    set({ view, jobs: {}, expanded: null, loadingMore: false })

  const applyPage = (id: number, answer: ActionsListing): void => {
    if (id !== opened) {
      // Late: main still holds what it listed for this page, unless a newer listing replaced it.
      if (answer.status === 'ready') forget(answer.listing)
      return
    }
    if (answer.status === 'busy') return
    if (answer.status !== 'ready') return ended(answer)
    const { view, jobs } = get()
    const before = view?.status === 'ready' && view.listing === answer.listing ? view.runs : []
    // A run listed again at a newer attempt: the earlier attempt's jobs aren't its.
    const kept = Object.fromEntries(
      Object.entries(jobs).filter(([run]) => !answer.runs.some((each) => String(each.id) === run))
    )
    set({
      view: {
        status: 'ready',
        listing: answer.listing,
        repository: answer.repository,
        runs: merged(before, answer.runs),
        total: answer.total,
        pages: answer.pages,
        more: answer.more,
        gaps: answer.gaps,
        readAt: answer.readAt
      },
      jobs: kept,
      loadingMore: false
    })
  }

  return {
    ...CLEARED,
    open: async (key, account, repository) => {
      const { view } = get()
      if (view?.status === 'ready') forget(view.listing)
      const id = ++opened
      // Filters stay for the same repository's Refresh; another repository starts afresh.
      set({
        ...(get().key === key ? {} : CLEARED),
        key,
        view: { status: 'reading' },
        jobs: {},
        expanded: null,
        loadingMore: false
      })
      try {
        applyPage(id, await window.desktop.openActionsRuns({ account, repository }))
      } catch {
        if (id === opened) ended({ status: 'error' })
      }
    },
    more: async () => {
      const { view, loadingMore } = get()
      if (view?.status !== 'ready' || !view.more || loadingMore) return
      const id = opened
      set({ loadingMore: true })
      try {
        applyPage(id, await window.desktop.moreActionsRuns(view.listing))
      } catch {
        if (id === opened) ended({ status: 'error' })
      } finally {
        if (id === opened) set({ loadingMore: false })
      }
    },
    toggle: async (run) => {
      const { view, expanded, jobs } = get()
      if (view?.status !== 'ready') return
      if (expanded === run.id) return set({ expanded: null })
      set({ expanded: run.id })
      const known = jobs[run.id]
      if (known !== undefined && known.status !== 'error' && known.status !== 'busy') return
      const id = opened
      set({ jobs: { ...get().jobs, [run.id]: { status: 'reading' } } })
      try {
        const answer = await window.desktop.readActionsJobs(view.listing, run.id, run.attempt)
        if (id !== opened) return
        if (answer.status === 'refused' || answer.status === 'problem') return ended(answer)
        set({ jobs: { ...get().jobs, [run.id]: answer } })
      } catch {
        if (id === opened) ended({ status: 'error' })
      }
    },
    close: () => {
      const { view } = get()
      opened++
      if (view?.status === 'ready') forget(view.listing)
      set(CLEARED)
    },
    setFilter: (change) => set(change)
  }
})
