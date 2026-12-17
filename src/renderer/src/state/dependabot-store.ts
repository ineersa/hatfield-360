import { useEffect } from 'react'
import { create } from 'zustand'
import type {
  DependabotAlert,
  DependabotSnoozeResult,
  DependabotView
} from '../../../shared/dependabot-api'
import {
  catchUpDue,
  liveUndo,
  livePackages,
  repositoryKey,
  stillAsked,
  trackedKeys,
  visibleDependabot
} from '../../../shared/dependabot-groups'
import type { AttentionSource, GitHubAccount } from '../../../shared/github-attention-api'
import {
  onTrackingAnswered,
  showsAuthored,
  useGitHubAttentionStore
} from './github-attention-store'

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
  /** A read or refresh asked of main for this opening and these accounts hasn't answered yet. */
  asking: boolean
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
  /**
   * Drops what belongs to accounts the queue no longer confirms (everything, drafts included), or
   * to repositories they no longer own or pin (only those: other drafts stay).
   */
  reconcile: (sources: readonly AttentionSource[]) => void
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
  /**
   * Forgets what is shown of a repository whose tracking changed (alerts, snoozes, drafts) and every
   * answer asked for before: none read before the change shows again, whatever it becomes.
   */
  forget: (account: GitHubAccount, repository: string) => void
}

/** Each opening of the GitHub view; an answer for an earlier one is dropped. */
let session = 0
let issued = 0
let applied = 0
/** Repositories this opening has asked GitHub for, by {@link repositoryKey}. */
let asked = new Set<string>()
/** The accounts and repositories last reconciled, so the same ones don't drop anything again. */
let accountsKey: string | null = null
let targetsKey: string | null = null
/** Whether the GitHub view is open: nothing is asked of main once it closes. */
let active = false
/** Counts snoozes and restores done: a view read before one is read again. */
let snoozed = 0
/** The queue's answer changed while a refresh ran: main's view is read again once it ends. */
let stale = false

/** Counts changes of the queue's accounts: an answer asked for before one is dropped. */
let epoch = 0
/** Reads and refreshes asked of main for this opening and accounts that haven't answered. */
let inFlight = 0
/** Counts tracking changes: an answer asked for before one is dropped. */
let forgotten = 0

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
  asking: false,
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

/**
 * The repositories a refresh read (whatever it found), as asked of GitHub this opening; one still
 * unread became a target after the refresh began, and is left for {@link DependabotState.catchUp}.
 */
const markAsked = (view: DependabotView | null): void => {
  if (view?.status !== 'ready') return
  for (const source of view.sources)
    for (const each of source.repositories)
      if (each.coverage !== 'unread') asked.add(repositoryKey(source.account, each.repository))
}

/**
 * A search typed under Security may name a package or an advisory: it doesn't outlive the alerts
 * it searched, on leaving or reopening the view or under another account.
 */
function clearSecuritySearch(): void {
  useGitHubAttentionStore.getState().setSecurityQuery('')
}

export const useDependabotStore = create<DependabotState>((set, get) => {
  /**
   * Keeps what the screen holds of a package (a draft, the one open, Undo) only while it may be
   * shown: its alert still read, for a repository and account the queue tracks now, and for Undo
   * still snoozed. Access lost, an alert gone, a snooze ended: it goes; other drafts stay.
   */
  const settle = (): void => {
    const { view, drafts, drafting, expandedPackage, undo } = get()
    const attention = useGitHubAttentionStore.getState().view
    const visible =
      view?.status === 'ready' && attention?.status === 'ready'
        ? visibleDependabot(view.sources, attention.sources)
        : []
    const live = livePackages(visible)
    set({
      drafts: Object.fromEntries(Object.entries(drafts).filter(([id]) => live.has(id))),
      drafting: drafting !== null && live.has(drafting) ? drafting : null,
      expandedPackage:
        expandedPackage !== null && live.has(expandedPackage) ? expandedPackage : null,
      undo: undo !== null && liveUndo(undo, visible, Date.now()) ? undo : null
    })
  }

  const request = async (call: () => Promise<DependabotView>): Promise<void> => {
    const id = ++issued
    const opened = session
    const accounts = epoch
    const before = snoozed
    const forgets = forgotten
    inFlight++
    set({ asking: true })
    // Only an answer of this opening and these accounts ends what it counts: they reset it.
    const current = (): boolean => opened === session && accounts === epoch
    try {
      const view = await call()
      if (!current() || forgets !== forgotten || id < applied) return
      applied = id
      set({ view, error: null })
      settle()
      // Read before a snooze answered: its snoozes may be older than what is shown.
      if (before !== snoozed) void get().read()
    } catch {
      // Main's message isn't shown: it could quote anything it read. What was shown before isn't
      // confirmed any more, so it goes too.
      if (!current() || forgets !== forgotten || id < applied) return
      applied = id
      set({ error: FAILED, view: null })
      settle()
    } finally {
      if (current()) {
        inFlight--
        if (inFlight === 0) set({ asking: false })
      }
    }
  }

  return {
    ...CLOSED,
    collapsed: false,
    open: () => {
      session++
      active = true
      stale = false
      inFlight = 0
      clearSecuritySearch()
      asked = new Set()
      accountsKey = null
      targetsKey = null
      set({ ...CLOSED })
      // Nothing read before shows until GitHub answers again for the accounts gh confirms now.
      void get().refresh()
    },
    close: () => {
      session++
      active = false
      stale = false
      inFlight = 0
      clearSecuritySearch()
      asked = new Set()
      accountsKey = null
      targetsKey = null
      set({ ...CLOSED })
    },
    read: () => (active ? request(() => window.desktop.readDependabot()) : Promise.resolve()),
    refresh: async () => {
      const opened = session
      const accounts = epoch
      // Another opening or other accounts reset what this one marks: it stops there.
      const current = (): boolean => opened === session && accounts === epoch
      if (get().refreshing || !active) return
      set({ refreshing: true })
      await request(() => window.desktop.refreshDependabot())
      if (!current()) return
      markAsked(get().view)
      // Pinned or discovered while it read: main's view names it unread, and it is read once. Still
      // refreshing meanwhile, so an earlier read never stands as the answer for those.
      while (stale) {
        stale = false
        await get().read()
        if (!current()) return
      }
      set({ refreshing: false })
      await get().catchUp()
    },
    catchUp: async () => {
      const { view, refreshing } = get()
      if (view?.status !== 'ready' || refreshing) return
      const due = catchUpDue(view.sources, asked)
      if (due.length === 0) return
      // Asked once an opening: one that still isn't read waits for Refresh, so nothing loops.
      for (const key of due) asked.add(key)
      await get().refresh()
    },
    reconcile: (sources) => {
      const accounts = sources.map((each) => each.account)
      const targets = trackedKeys(sources)
      // A repository unpinned, or of an account gone, is asked again once tracked again.
      asked = stillAsked(asked, sources)
      const nextAccounts = accountsOf(accounts)
      const nextTargets = [...targets].toSorted().join(',')
      const first = accountsKey === null
      const accountsChanged = !first && accountsKey !== nextAccounts
      const targetsChanged = !first && targetsKey !== nextTargets
      accountsKey = nextAccounts
      targetsKey = nextTargets
      const { view, expanded, lower } = get()
      if (accountsChanged) {
        // Another account, or one gone: nothing drafted, opened, searched or snoozed for the
        // earlier ones stays, and nothing asked for them is shown when it comes.
        epoch++
        inFlight = 0
        stale = false
        clearSecuritySearch()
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
        return
      }
      if (!targetsChanged) return
      // A repository unpinned or no longer the account's: what was its goes, the rest stays.
      const trackedRepository = (key: string): boolean =>
        [...targets].some((each) => {
          const [host = '', , repository = ''] = each.split(' ')
          return key === `${host}/${repository}`
        })
      set({
        expanded: Object.fromEntries(
          Object.entries(expanded).filter(([key]) => trackedRepository(key))
        ),
        lower: Object.fromEntries(Object.entries(lower).filter(([key]) => trackedRepository(key)))
      })
      settle()
    },
    snooze: async (account, repository, id, label, alerts, action, focusAfter) => {
      const opened = session
      const accounts = epoch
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
      if (opened !== session || accounts !== epoch || view?.status !== 'ready') return
      if (result.status !== 'done') {
        set({
          notice:
            'gh isn’t signed in to that account now, or the alerts changed since they were read; nothing changed.'
        })
        void get().read()
        return
      }
      snoozed++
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
      // Answered after access was lost or the alerts changed: nothing of it stays.
      settle()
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
      set((state) => ({ drafts: { ...state.drafts, [id]: title }, drafting: null })),
    forget: (account, repository) => {
      forgotten++
      asked.delete(repositoryKey(account, repository))
      const { view } = get()
      const name = repository.toLowerCase()
      if (view?.status === 'ready')
        set({
          view: {
            ...view,
            sources: view.sources.map((source) =>
              sameAccount(source.account, account)
                ? {
                    ...source,
                    repositories: source.repositories.filter(
                      (each) => each.repository.toLowerCase() !== name
                    ),
                    snoozes: Object.fromEntries(
                      Object.entries(source.snoozes).filter(
                        ([key]) => key.slice(0, key.lastIndexOf('#')) !== name
                      )
                    )
                  }
                : source
            )
          }
        })
      // Its drafts, open package and Undo go with what they were of.
      settle()
    }
  }
})

onTrackingAnswered((account, repository) =>
  useDependabotStore.getState().forget(account, repository)
)

/** Reads the queue, then Dependabot alerts of the repositories it now tracks. */
async function refreshWithAlerts(): Promise<void> {
  const opened = session
  await useGitHubAttentionStore.getState().refresh()
  // Closed meanwhile: nothing more is asked.
  if (opened === session) await useDependabotStore.getState().refresh()
}

/**
 * Attention's Refresh, in its header and the side panel alike: Created by me's own while it shows,
 * never under Manage repositories.
 */
export function refreshAttention(): Promise<void> {
  const attention = useGitHubAttentionStore.getState()
  return showsAuthored(attention) && !attention.managing
    ? attention.refreshAuthored()
    : refreshWithAlerts()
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
    useDependabotStore.getState().reconcile(attention.status === 'ready' ? attention.sources : [])
    // As reconciled: other accounts end the earlier refresh, so these are read now.
    const store = useDependabotStore.getState()
    if (store.refreshing) {
      stale = true
      return
    }
    // Not read, or the last read failed: Refresh reads again, nothing here loops.
    if (store.view === null) return
    const opened = session
    const accounts = epoch
    void store
      .read()
      .then(() =>
        opened === session && accounts === epoch
          ? useDependabotStore.getState().catchUp()
          : undefined
      )
  }, [attention])
}
