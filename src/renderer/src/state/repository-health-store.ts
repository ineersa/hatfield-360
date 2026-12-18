import { useEffect } from 'react'
import { create } from 'zustand'
import {
  BROWSE_DEFAULTS,
  changeBrowse,
  type RepositoryBrowse
} from '../../../shared/repository-browser'
import type { GitHubAccount } from '../../../shared/github-attention-api'
import type { RepositoryHealthView } from '../../../shared/repository-health-api'
import { overviewReads } from '../../../shared/repository-overview'
import { useDependabotStore } from './dependabot-store'
import { onTrackingAnswered, useGitHubAttentionStore } from './github-attention-store'

type RepositoryHealthState = {
  /** The default branches main has for the accounts gh confirms; null until it answers this opening. */
  view: RepositoryHealthView | null
  refreshing: boolean
  /** A call to main that failed, in the app's words; the last view stays. */
  error: string | null
  /** The row whose details show, by `host/owner/repo`. */
  expanded: string | null
  /** Reads what main has, then from GitHub what {@link RepositoryHealthState.catchUp} finds due. */
  open: () => Promise<void>
  close: () => void
  /** Reads main's copy again: what is owned or pinned may have changed. */
  read: () => Promise<void>
  /**
   * Reads from GitHub what this opening doesn't have current: stale pull requests or another
   * account's, then default branches never read or stale. Each is asked for once an opening, so
   * one that can't be read (no access, a failure) isn't asked for again until Refresh.
   */
  catchUp: () => Promise<void>
  /** Reads the default branches from GitHub again. */
  refresh: () => Promise<void>
  /** Reads pull requests, then default branches: the Repositories view's Refresh. */
  refreshAll: () => Promise<void>
  setExpanded: (key: string | null) => void
  /** The table's search, filters and order: local, never a read or a tracking change. */
  browse: RepositoryBrowse
  /** What the list shows: the health table or the latest stable releases. */
  tab: RepositoriesTab
  /** The repository opened in the main pane, by `host/owner/repo`, and the part of it shown. */
  detail: { key: string; section: RepositorySection } | null
  /** Where Back returns to: the row opened from and how far the list was scrolled. */
  returnTo: { key: string; scrollTop: number } | null
  setBrowse: (change: Partial<RepositoryBrowse>) => void
  /** Clears the search and filters; the order stays. */
  clearBrowse: () => void
  setTab: (tab: RepositoriesTab) => void
  openDetail: (key: string, scrollTop: number, section?: RepositorySection) => void
  setSection: (section: RepositorySection) => void
  /** Back to the list as it was left; `returnTo` stays for the list to restore, then is dropped. */
  closeDetail: () => void
  restored: () => void
  /**
   * Forgets what is shown of a repository whose tracking changed, and every answer asked for
   * before: none read before the change shows again, whatever it becomes. It is read again once.
   */
  forget: (account: GitHubAccount, repository: string) => void
}

type RepositoriesTab = 'health' | 'releases'

/** A repository's parts in the main pane; release history (#252) joins Releases. */
export type RepositorySection = 'overview' | 'actions' | 'releases' | 'security'

/** Each opening of the Repositories view; an answer for an earlier one is dropped. */
let session = 0
let issued = 0
let applied = 0
/** What this opening has asked GitHub for: `pull requests`, and default branches by key. */
let asked = new Set<string>()
/** Whether the Repositories view shows: nothing is read from GitHub once it is left. */
let active = false
/** The accounts the last view applied was for: another set drops the search and the page open. */
let accounts: string | null = null
/** Counts tracking changes: an answer asked for before one is dropped. */
let trackingChanges = 0
const PULL_REQUESTS = 'pull requests'

const FAILED = 'The repositories couldn’t be read.'

/** Leaving Repositories forgets the search, the page open and where to return to. */
const forgotten = (
  browse: RepositoryBrowse
): Pick<RepositoryHealthState, 'browse' | 'detail' | 'returnTo' | 'expanded'> => ({
  browse: { ...browse, query: '' },
  expanded: null,
  detail: null,
  returnTo: null
})

export const useRepositoryHealthStore = create<RepositoryHealthState>((set, get) => {
  const request = async (call: () => Promise<RepositoryHealthView>): Promise<void> => {
    const id = ++issued
    const opened = session
    const changes = trackingChanges
    try {
      const view = await call()
      if (opened !== session || changes !== trackingChanges || id < applied) return
      applied = id
      const signature =
        view.status === 'ready'
          ? view.sources
              .map(({ account }) => `${account.host} ${account.login}`)
              .toSorted()
              .join(',')
          : view.status
      // The search and an open page were for accounts gh no longer confirms: neither outlives them.
      const changed = accounts !== null && accounts !== signature
      accounts = signature
      set({
        view,
        error: null,
        ...(changed ? forgotten(get().browse) : {})
      })
      // The queue shows nothing gh no longer confirms either, whichever destination shows next.
      useGitHubAttentionStore.getState().reconcile(view)
    } catch {
      // Main's message isn't shown: it could quote anything it read.
      if (opened === session && changes === trackingChanges && id >= applied) set({ error: FAILED })
    }
  }

  return {
    view: null,
    refreshing: false,
    error: null,
    expanded: null,
    open: async () => {
      session++
      asked = new Set()
      active = true
      accounts = null
      set({ view: null, error: null, refreshing: false, ...forgotten(get().browse) })
      const opened = session
      await request(() => window.desktop.readRepositoryHealth())
      if (opened === session) await get().catchUp()
    },
    close: () => {
      session++
      asked = new Set()
      active = false
      accounts = null
      set({ view: null, error: null, refreshing: false, ...forgotten(get().browse) })
    },
    read: () => request(() => window.desktop.readRepositoryHealth()),
    catchUp: async () => {
      const opened = session
      const { view, refreshing } = get()
      const attention = useGitHubAttentionStore.getState()
      if (view?.status !== 'ready' || attention.view?.status !== 'ready' || refreshing) return
      const due = overviewReads(attention.view.sources, view.sources, Date.now())
      if (due.pullRequests && !asked.has(PULL_REQUESTS)) {
        asked.add(PULL_REQUESTS)
        // The queue's new answer reads this again ({@link useRepositoryHealth}).
        if (!attention.refreshing) await attention.refresh()
        return
      }
      const branches = due.branches.filter((key) => !asked.has(key))
      if (branches.length === 0 || opened !== session) return
      for (const key of branches) asked.add(key)
      await get().refresh()
    },
    refresh: async () => {
      const opened = session
      if (get().refreshing || !active) return
      set({ refreshing: true })
      await request(() => window.desktop.refreshRepositoryHealth())
      if (opened === session) set({ refreshing: false })
    },
    refreshAll: async () => {
      const opened = session
      await useGitHubAttentionStore.getState().refresh()
      if (opened === session)
        await Promise.all([get().refresh(), useDependabotStore.getState().refresh()])
    },
    setExpanded: (key) => set({ expanded: key }),
    browse: BROWSE_DEFAULTS,
    tab: 'health',
    detail: null,
    returnTo: null,
    setBrowse: (change) => set({ browse: changeBrowse(get().browse, change) }),
    clearBrowse: () => set({ browse: { ...BROWSE_DEFAULTS, sort: get().browse.sort } }),
    setTab: (tab) => set({ tab }),
    openDetail: (key, scrollTop, section = 'overview') =>
      set({ detail: { key, section }, returnTo: { key, scrollTop } }),
    setSection: (section) => {
      const { detail } = get()
      if (detail !== null) set({ detail: { ...detail, section } })
    },
    closeDetail: () => set({ detail: null }),
    restored: () => set({ returnTo: null }),
    forget: (account, repository) => {
      trackingChanges++
      const key = `${account.host}/${repository}`.toLowerCase()
      asked.delete(key)
      const { view, expanded, detail } = get()
      set({
        expanded: expanded === key ? null : expanded,
        // Its page shows nothing read before: back to the list, which keeps its place.
        detail: detail?.key === key ? null : detail,
        view:
          view?.status === 'ready'
            ? {
                ...view,
                sources: view.sources.map((source) =>
                  source.account.host === account.host && source.account.login === account.login
                    ? {
                        ...source,
                        entries: source.entries.filter(
                          (entry) => entry.repository.toLowerCase() !== repository.toLowerCase()
                        )
                      }
                    : source
                )
              }
            : view
      })
    }
  }
})

onTrackingAnswered((account, repository) =>
  useRepositoryHealthStore.getState().forget(account, repository)
)

/**
 * Reads the default branches while the Repositories view is on screen, never before: nothing is
 * read at startup or while only Attention shows. When the queue's answer changes (accounts, pins,
 * owned repositories, pull requests), main's copy is read again and what is now due caught up.
 */
export function useRepositoryHealth(): void {
  const attention = useGitHubAttentionStore((state) => state.view)
  useEffect(() => {
    void useRepositoryHealthStore.getState().open()
    return () => useRepositoryHealthStore.getState().close()
  }, [])
  useEffect(() => {
    const store = useRepositoryHealthStore.getState()
    if (attention === null || store.view === null) return
    const opened = session
    void store
      .read()
      .then(() => (opened === session ? useRepositoryHealthStore.getState().catchUp() : undefined))
  }, [attention])
}
