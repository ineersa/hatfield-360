import { create } from 'zustand'
import { onTrackingAnswered } from './github-attention-store'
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
  /** Whose runs show: {@link actionsOwner} of the account and repository; null while none is open. */
  owner: string | null
  view: ActionsView | null
  loadingMore: boolean
  /** Read older runs found another read of the listing under way, and read nothing. */
  moreBusy: boolean
  /** Jobs read by run id, of the attempt listed. */
  jobs: Record<number, JobsView>
  expanded: number | null
  filter: RunFilter
  /** A workflow's or ref's name, or null for any. */
  workflow: string | null
  ref: string | null
  /** Starts a listing of the repository's runs: on opening its Actions, and on Refresh. */
  open: (account: GitHubAccount, repository: string) => Promise<void>
  more: () => Promise<void>
  /** Shows or hides a run's jobs, reading them the first time. */
  toggle: (run: ActionsRun) => Promise<void>
  close: () => void
  setFilter: (change: Partial<Pick<RepositoryActionsState, 'filter' | 'workflow' | 'ref'>>) => void
}

/** Each listing this page starts; an answer for an earlier one is dropped. */
let opened = 0
/** The page's number for the listing it holds now (sent with its open), or 0 for none. */
let held = 0

/** The account and repository a listing is for: what shows is only ever this owner's. */
export const actionsOwner = (account: GitHubAccount, repository: string): string =>
  `${account.host} ${account.login} ${repository.toLowerCase()}`

const CLEARED = {
  owner: null,
  view: null,
  loadingMore: false,
  moreBusy: false,
  jobs: {},
  expanded: null,
  filter: 'all',
  workflow: null,
  ref: null
} as const

/**
 * Tells main the listing the page's `request` started is done with, begun or not; main leaves a
 * newer one alone.
 */
const forget = (request: number): void =>
  void window.desktop.closeActionsRuns(request).catch(() => undefined)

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
  /** A listing that ended (a refusal, a failure): nothing of it stays, its filters' names neither. */
  const ended = (view: ActionsView): void => set({ ...CLEARED, owner: get().owner, view })

  const applyPage = (id: number, answer: ActionsListing): void => {
    if (id !== opened) {
      // Late: main may still hold this listing, unless a newer one replaced it.
      forget(id)
      return
    }
    // Another read of the listing was under way (jobs): nothing was read, and the page says so.
    if (answer.status === 'busy') return set({ loadingMore: false, moreBusy: true })
    if (answer.status !== 'ready') return ended(answer)
    const { view, jobs, expanded, workflow, ref } = get()
    const before = view?.status === 'ready' && view.listing === answer.listing ? view.runs : []
    // A run listed again at a newer attempt: the earlier attempt's jobs aren't its, nor is it open.
    const replaced = new Set(answer.runs.map((run) => run.id))
    const kept = Object.fromEntries(
      Object.entries(jobs).filter(([run]) => !replaced.has(Number(run)))
    )
    const runs = merged(before, answer.runs)
    set({
      // A workflow or ref no run read has any more can't be picked, so it isn't kept picked.
      workflow: runs.some((run) => run.workflow === workflow) ? workflow : null,
      ref: runs.some((run) => run.ref === ref) ? ref : null,
      expanded: expanded !== null && replaced.has(expanded) ? null : expanded,
      view: {
        status: 'ready',
        listing: answer.listing,
        repository: answer.repository,
        runs,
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
    open: async (account, repository) => {
      if (held !== 0) forget(held)
      const id = ++opened
      held = id
      const owner = actionsOwner(account, repository)
      // Filters stay for the same account and repository's Refresh; anything else starts afresh.
      set({
        ...(get().owner === owner ? {} : CLEARED),
        owner,
        view: { status: 'reading' },
        jobs: {},
        expanded: null,
        loadingMore: false,
        moreBusy: false
      })
      try {
        applyPage(id, await window.desktop.openActionsRuns({ account, repository }, id))
      } catch {
        if (id === opened) ended({ status: 'error' })
      }
    },
    more: async () => {
      const { view, loadingMore } = get()
      if (view?.status !== 'ready' || !view.more || loadingMore) return
      const id = opened
      set({ loadingMore: true, moreBusy: false })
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
      // Main stops the listing even while its first page is read: it asks GitHub nothing more.
      if (held !== 0) forget(held)
      held = 0
      opened++
      set(CLEARED)
    },
    setFilter: (change) => set(change)
  }
})

// Main forgot the repository's listing when its tracking changed: nothing of it shows again here,
// runs, jobs and filters alike, whatever its tracking becomes.
onTrackingAnswered((account, repository) => {
  if (useRepositoryActionsStore.getState().owner === actionsOwner(account, repository))
    useRepositoryActionsStore.getState().close()
})
