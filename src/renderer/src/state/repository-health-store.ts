import { useEffect } from 'react'
import { create } from 'zustand'
import { staleRead } from '../../../shared/github-attention'
import type { RepositoryHealthView } from '../../../shared/repository-health-api'
import { useGitHubAttentionStore } from './github-attention-store'

type RepositoryHealthState = {
  /** The default branches main has for the accounts gh confirms; null until it answers this opening. */
  view: RepositoryHealthView | null
  refreshing: boolean
  /** A call to main that failed, in the app's words; the last view stays. */
  error: string | null
  /** The row whose details show, by `host/owner/repo`. */
  expanded: string | null
  /** Reads what main has; GitHub too when that was never read or is stale. */
  open: () => Promise<void>
  close: () => void
  /** Reads main's copy again: what is owned or pinned may have changed. */
  read: () => Promise<void>
  /** Reads the default branches from GitHub again. */
  refresh: () => Promise<void>
  /** Reads pull requests, then default branches: the Repositories view's Refresh. */
  refreshAll: () => Promise<void>
  setExpanded: (key: string | null) => void
}

/** Each opening of the Repositories view; an answer for an earlier one is dropped. */
let session = 0
let issued = 0
let applied = 0

const FAILED = 'The repositories couldn’t be read.'

export const useRepositoryHealthStore = create<RepositoryHealthState>((set, get) => {
  const request = async (call: () => Promise<RepositoryHealthView>): Promise<void> => {
    const id = ++issued
    const opened = session
    try {
      const view = await call()
      if (opened !== session || id < applied) return
      applied = id
      set({ view, error: null })
    } catch {
      // Main's message isn't shown: it could quote anything it read.
      if (opened === session && id >= applied) set({ error: FAILED })
    }
  }

  return {
    view: null,
    refreshing: false,
    error: null,
    expanded: null,
    open: async () => {
      session++
      set({ view: null, error: null, refreshing: false })
      const opened = session
      await request(() => window.desktop.readRepositoryHealth())
      const { view, refreshing } = get()
      if (
        opened === session &&
        view?.status === 'ready' &&
        !refreshing &&
        view.sources.some((source) => staleRead(source.syncedAt, Date.now()))
      )
        await get().refresh()
    },
    close: () => {
      session++
      set({ view: null, error: null, refreshing: false })
    },
    read: () => request(() => window.desktop.readRepositoryHealth()),
    refresh: async () => {
      if (get().refreshing) return
      const opened = session
      set({ refreshing: true })
      await request(() => window.desktop.refreshRepositoryHealth())
      if (opened === session) set({ refreshing: false })
    },
    refreshAll: async () => {
      await useGitHubAttentionStore.getState().refresh()
      await get().refresh()
    },
    setExpanded: (key) => set({ expanded: key })
  }
})

/**
 * Reads the default branches while the Repositories view is on screen, never before: nothing is
 * read at startup or while only Attention shows. What is owned or pinned is read again from main
 * whenever the GitHub view's accounts or sources change.
 */
export function useRepositoryHealth(): void {
  const attention = useGitHubAttentionStore((state) => state.view)
  useEffect(() => {
    void useRepositoryHealthStore.getState().open()
    return () => useRepositoryHealthStore.getState().close()
  }, [])
  useEffect(() => {
    const store = useRepositoryHealthStore.getState()
    if (attention?.status === 'ready' && store.view !== null && !store.refreshing) void store.read()
  }, [attention])
}
