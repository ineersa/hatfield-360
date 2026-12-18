import { create } from 'zustand'
import { onTrackingAnswered } from './github-attention-store'
import type { GitHubAccount } from '../../../shared/github-attention-api'
import type {
  PublishedRelease,
  ReleaseHistory,
  ReleaseNotesAnswer,
  ReleasesListing
} from '../../../shared/release-history-api'

type Refused = Extract<ReleasesListing, { status: 'refused' | 'problem' }>

/** The open repository's releases as this page has read them: nothing is kept once it closes. */
export type ReleasesView =
  | { status: 'reading' }
  /** A call to main that failed: its words aren't shown. */
  | { status: 'error' }
  | Refused
  | {
      status: 'ready'
      listing: number
      repository: string
      history: ReleaseHistory
      readAt: string
    }

export type NotesView =
  | { status: 'reading' }
  | Extract<ReleaseNotesAnswer, { status: 'busy' | 'not-listed' | 'ready' }>

type ReleaseHistoryState = {
  /** Whose releases show: {@link releasesOwner} of the account and repository; null while none is open. */
  owner: string | null
  view: ReleasesView | null
  loadingMore: boolean
  /** Read older releases found another page being read, and read nothing. */
  moreBusy: boolean
  /** Notes read by release ID, while the page shows them. */
  notes: Record<number, NotesView>
  expanded: number | null
  /** Prereleases show beside stable releases; stable only by default. */
  prereleases: boolean
  /** Starts a listing of the repository's releases: on opening its Releases, and on Refresh. */
  open: (account: GitHubAccount, repository: string) => Promise<void>
  more: () => Promise<void>
  /** Shows or hides a release's notes, reading them the first time. */
  toggle: (release: PublishedRelease) => Promise<void>
  close: () => void
  /** Hiding prereleases folds one open and forgets their notes. */
  setPrereleases: (shown: boolean) => void
}

/** Each listing this page starts; an answer for an earlier one is dropped. */
let opened = 0
/** The page's number for the listing it holds now (sent with its open), or 0 for none. */
let held = 0

/** The account and repository a listing is for: what shows is only ever this owner's. */
export const releasesOwner = (account: GitHubAccount, repository: string): string =>
  `${account.host} ${account.login} ${repository.toLowerCase()}`

const CLEARED = {
  owner: null,
  view: null,
  loadingMore: false,
  moreBusy: false,
  notes: {},
  expanded: null,
  prereleases: false
} as const

/**
 * Tells main the listing the page's `request` started is done with, begun or not; main leaves a
 * newer one alone.
 */
const forget = (request: number): void =>
  void window.desktop.closeReleaseHistory(request).catch(() => undefined)

/** The releases the page shows now: stable ones, and prereleases when asked for. */
export const shownReleases = (history: ReleaseHistory, prereleases: boolean): PublishedRelease[] =>
  history.releases.filter((release) => prereleases || !release.prerelease)

export const useReleaseHistoryStore = create<ReleaseHistoryState>((set, get) => {
  /** A listing that ended (a refusal, a failure): nothing of it stays, its notes neither. */
  const ended = (view: ReleasesView): void =>
    set({ ...CLEARED, owner: get().owner, prereleases: get().prereleases, view })

  const applyPage = (id: number, answer: ReleasesListing): void => {
    if (id !== opened) {
      // Late: main may still hold this listing, unless a newer one replaced it.
      forget(id)
      return
    }
    if (answer.status === 'busy') return set({ loadingMore: false, moreBusy: true })
    if (answer.status !== 'ready') return ended(answer)
    set({ view: answer, loadingMore: false })
  }

  return {
    ...CLEARED,
    open: async (account, repository) => {
      if (held !== 0) forget(held)
      const id = ++opened
      held = id
      const owner = releasesOwner(account, repository)
      // The prerelease choice stays for the same account and repository's Refresh only.
      set({
        ...CLEARED,
        prereleases: get().owner === owner && get().prereleases,
        owner,
        view: { status: 'reading' }
      })
      try {
        applyPage(id, await window.desktop.openReleaseHistory({ account, repository }, id))
      } catch {
        if (id === opened) ended({ status: 'error' })
      }
    },
    more: async () => {
      const { view, loadingMore } = get()
      if (view?.status !== 'ready' || view.history.end !== null || loadingMore) return
      const id = opened
      set({ loadingMore: true, moreBusy: false })
      try {
        applyPage(id, await window.desktop.moreReleaseHistory(view.listing))
      } catch {
        if (id === opened) ended({ status: 'error' })
      } finally {
        if (id === opened) set({ loadingMore: false })
      }
    },
    toggle: async (release) => {
      const { view, expanded, notes } = get()
      if (view?.status !== 'ready') return
      if (expanded === release.id) return set({ expanded: null })
      set({ expanded: release.id })
      const known = notes[release.id]
      if (known !== undefined && known.status !== 'busy') return
      const id = opened
      set({ notes: { ...get().notes, [release.id]: { status: 'reading' } } })
      try {
        const answer = await window.desktop.readReleaseNotes(view.listing, release.id)
        if (id !== opened) return
        // Main ended the listing: nothing of it stays, whatever was asked for since.
        if (answer.status === 'refused' || answer.status === 'problem') return ended(answer)
        // Its notes forgotten meanwhile (prereleases hidden): a late answer doesn't bring them back.
        if (get().notes[release.id]?.status !== 'reading') return
        set({ notes: { ...get().notes, [release.id]: answer } })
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
    setPrereleases: (shown) => {
      const { view, notes, expanded } = get()
      if (shown || view?.status !== 'ready') return set({ prereleases: shown })
      const hidden = new Set(
        view.history.releases.filter((release) => release.prerelease).map((release) => release.id)
      )
      set({
        prereleases: false,
        expanded: expanded !== null && hidden.has(expanded) ? null : expanded,
        notes: Object.fromEntries(Object.entries(notes).filter(([id]) => !hidden.has(Number(id))))
      })
    }
  }
})

// Main forgot the repository's listing when its tracking changed: nothing of it shows again here,
// releases, notes and choices alike, whatever its tracking becomes.
onTrackingAnswered((account, repository) => {
  if (useReleaseHistoryStore.getState().owner === releasesOwner(account, repository))
    useReleaseHistoryStore.getState().close()
})
