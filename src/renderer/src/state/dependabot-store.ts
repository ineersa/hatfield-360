import { useEffect } from 'react'
import { create } from 'zustand'
import type {
  DependabotAlert,
  DependabotSnoozeResult,
  DependabotView
} from '../../../shared/dependabot-api'
import type { GitHubAccount } from '../../../shared/github-attention-api'
import { useGitHubAttentionStore } from './github-attention-store'

/** The last snooze, which Undo takes back. */
type SnoozeUndo = {
  account: GitHubAccount
  repository: string
  alerts: DependabotAlert[]
  /** The package snoozed, for focus to go back to. */
  id: string
  label: string
}

type DependabotState = {
  /** What main read this opening, for the accounts gh confirms; null until it answers. */
  view: DependabotView | null
  refreshing: boolean
  /** A call to main that failed, in the app's words. */
  error: string | null
  /** Why the last snooze or restore didn't happen. */
  notice: string | null
  /** The section is folded under All. */
  collapsed: boolean
  /** Repository rows open, by `host/owner/repo`. */
  expanded: Record<string, boolean>
  /** Repositories whose moderate and low packages show. */
  lower: Record<string, boolean>
  /** The package whose alerts show, by its id. */
  expandedPackage: string | null
  coverageOpen: boolean
  snoozedOpen: boolean
  undo: SnoozeUndo | null
  /** Where focus goes once the section renders: a package or repository row, by id or key. */
  focus: string | null
  /**
   * Task titles drafted on this screen, by package id: never sent anywhere, dropped when the view
   * closes or its accounts change.
   */
  drafts: Record<string, string>
  /** The package whose draft is being edited. */
  drafting: string | null
  open: () => void
  close: () => void
  /** Reads main's copy again: what is owned or pinned, or who is signed in, may have changed. */
  read: () => Promise<void>
  /** Reads open alerts from GitHub again. */
  refresh: () => Promise<void>
  /** Reads from GitHub repositories this opening hasn't read yet, once each. */
  catchUp: () => Promise<void>
  /** Drops what belongs to accounts the queue no longer confirms. */
  reconcile: (accounts: readonly GitHubAccount[]) => void
  snooze: (
    account: GitHubAccount,
    repository: string,
    id: string,
    label: string,
    alerts: DependabotAlert[],
    action: 'snooze' | 'restore',
    focusAfter: string | null
  ) => Promise<void>
  undoSnooze: () => Promise<void>
  focused: () => void
  toggleCollapsed: () => void
  toggleRepository: (key: string) => void
  toggleLower: (key: string) => void
  setExpandedPackage: (id: string | null) => void
  toggleCoverage: () => void
  toggleSnoozed: () => void
  /** Opens a repository's alerts, as Repositories' Security column asks. */
  showRepository: (key: string) => void
  setDrafting: (id: string | null) => void
  saveDraft: (id: string, title: string) => void
}

/** Each opening of the GitHub view; an answer for an earlier one is dropped. */
let session = 0
let issued = 0
let applied = 0
/** Repositories this opening has asked GitHub for, by `host/owner/repo` in lower case. */
let asked = new Set<string>()
/** The accounts last reconciled, so the same accounts don't drop anything again. */
let accountsKey: string | null = null

const FAILED = 'Dependabot alerts couldn’t be read.'

const accountsOf = (accounts: readonly GitHubAccount[]): string =>
  accounts
    .map((each) => `${each.host} ${each.login}`)
    .toSorted()
    .join(',')

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

const CLOSED = {
  view: null,
  refreshing: false,
  error: null,
  notice: null,
  expanded: {},
  lower: {},
  expandedPackage: null,
  coverageOpen: false,
  snoozedOpen: false,
  undo: null,
  focus: null,
  drafts: {},
  drafting: null
} as const

/** Every repository of the view, as asked of GitHub this opening. */
/**
 * The repositories a refresh read (whatever it found), as asked of GitHub this opening; one still
 * unread became a target after the refresh began, and is left for {@link DependabotState.catchUp}.
 */
const markAsked = (view: DependabotView | null): void => {
  if (view?.status !== 'ready') return
  for (const source of view.sources)
    for (const each of source.repositories)
      if (each.coverage !== 'unread')
        asked.add(`${source.account.host}/${each.repository}`.toLowerCase())
}

export const useDependabotStore = create<DependabotState>((set, get) => {
  const request = async (call: () => Promise<DependabotView>): Promise<void> => {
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
    ...CLOSED,
    collapsed: false,
    open: () => {
      session++
      asked = new Set()
      accountsKey = null
      set({ ...CLOSED })
      // Nothing read before shows until GitHub answers again for the accounts gh confirms now.
      void get().refresh()
    },
    close: () => {
      session++
      asked = new Set()
      accountsKey = null
      set({ ...CLOSED })
    },
    read: () => request(() => window.desktop.readDependabot()),
    refresh: async () => {
      const opened = session
      if (get().refreshing) return
      set({ refreshing: true })
      await request(() => window.desktop.refreshDependabot())
      if (opened !== session) return
      markAsked(get().view)
      set({ refreshing: false })
    },
    catchUp: async () => {
      const { view, refreshing } = get()
      if (view?.status !== 'ready' || refreshing) return
      const due = view.sources.flatMap((source) =>
        source.repositories
          .filter((each) => each.coverage === 'unread')
          .map((each) => `${source.account.host}/${each.repository}`.toLowerCase())
          .filter((key) => !asked.has(key))
      )
      if (due.length === 0) return
      // Asked once an opening: one that still isn't read waits for Refresh, so nothing loops.
      for (const key of due) asked.add(key)
      await get().refresh()
    },
    reconcile: (accounts) => {
      const key = accountsOf(accounts)
      if (accountsKey === key) return
      const first = accountsKey === null
      accountsKey = key
      if (first) return
      // Another account, or one gone: nothing drafted, opened or snoozed for the earlier ones stays.
      const { view } = get()
      set({
        ...CLOSED,
        view:
          view?.status === 'ready'
            ? {
                ...view,
                sources: view.sources.filter((source) =>
                  accounts.some((each) => sameAccount(each, source.account))
                )
              }
            : view
      })
    },
    snooze: async (account, repository, id, label, alerts, action, focusAfter) => {
      const opened = session
      let result: DependabotSnoozeResult
      try {
        result = await window.desktop.snoozeDependabot({
          account,
          repository,
          action,
          alerts: alerts.map(({ number, advisory, severity }) => ({ number, advisory, severity }))
        })
      } catch {
        result = { status: 'unavailable' }
      }
      const { view } = get()
      if (opened !== session || view?.status !== 'ready') return
      if (result.status !== 'done') {
        set({
          notice:
            'gh isn’t signed in to that account now, or the alerts changed since they were read; nothing changed.'
        })
        void get().read()
        return
      }
      const { snoozes } = result
      set({
        view: {
          ...view,
          sources: view.sources.map((source) =>
            sameAccount(source.account, account) ? { ...source, snoozes } : source
          )
        },
        notice: null,
        expandedPackage: action === 'snooze' ? null : get().expandedPackage,
        undo: action === 'snooze' ? { account, repository, alerts, id, label } : null,
        focus: focusAfter
      })
    },
    undoSnooze: async () => {
      const { undo } = get()
      if (undo === null) return
      await get().snooze(
        undo.account,
        undo.repository,
        undo.id,
        undo.label,
        undo.alerts,
        'restore',
        undo.id
      )
    },
    focused: () => set({ focus: null }),
    toggleCollapsed: () => set((state) => ({ collapsed: !state.collapsed })),
    toggleRepository: (key) =>
      set((state) => ({ expanded: { ...state.expanded, [key]: !state.expanded[key] } })),
    toggleLower: (key) => set((state) => ({ lower: { ...state.lower, [key]: !state.lower[key] } })),
    setExpandedPackage: (id) => set({ expandedPackage: id }),
    toggleCoverage: () => set((state) => ({ coverageOpen: !state.coverageOpen })),
    toggleSnoozed: () => set((state) => ({ snoozedOpen: !state.snoozedOpen })),
    showRepository: (key) =>
      set((state) => ({
        collapsed: false,
        expanded: { ...state.expanded, [key]: true },
        focus: key
      })),
    setDrafting: (id) => set({ drafting: id }),
    saveDraft: (id, title) =>
      set((state) => ({ drafts: { ...state.drafts, [id]: title }, drafting: null }))
  }
})

/** Reads the queue, then Dependabot alerts of the repositories it now tracks: Attention's Refresh. */
export async function refreshWithAlerts(): Promise<void> {
  await useGitHubAttentionStore.getState().refresh()
  await useDependabotStore.getState().refresh()
}

/**
 * Reads open Dependabot alerts while the GitHub view is open, from GitHub on opening: nothing kept
 * from an earlier opening shows before that. When the queue's answer changes (accounts, pins,
 * owned repositories), main's copy is read again and repositories not read yet are read.
 */
export function useDependabotView(): void {
  const attention = useGitHubAttentionStore((state) => state.view)
  useEffect(() => {
    useDependabotStore.getState().open()
    return () => useDependabotStore.getState().close()
  }, [])
  useEffect(() => {
    if (attention === null) return
    const store = useDependabotStore.getState()
    store.reconcile(
      attention.status === 'ready' ? attention.sources.map((each) => each.account) : []
    )
    if (store.view === null) return
    const opened = session
    void store
      .read()
      .then(() => (opened === session ? useDependabotStore.getState().catchUp() : undefined))
  }, [attention])
}
