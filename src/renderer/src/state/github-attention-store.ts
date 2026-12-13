import { useEffect } from 'react'
import { create } from 'zustand'
import { inWorkspace, repositoryOf, type QueueScope } from '../../../shared/github-attention'
import type {
  AttentionGroup,
  AttentionItem,
  AttentionView,
  GitHubAccount,
  TriageAction
} from '../../../shared/github-attention-api'
import { useTaskScopeKey } from './task-board-store'

/** A queue read longer ago than this is read again when the GitHub view opens. */
const STALE_AFTER_MS = 5 * 60_000

/** How often ages, Quiet and snoozes are judged again while the view is open; GitHub isn't read. */
const CLOCK_MS = 60_000

export type QueueSection = AttentionGroup | 'set-aside'

/** The last Reviewed or Snooze, which Undo takes back. */
type TriageUndo = { account: GitHubAccount; key: string; title: string; done: string }

type GitHubAttentionState = {
  /** What main read for the accounts gh confirmed; null until it answers for this opening. */
  view: AttentionView | null
  refreshing: boolean
  /** A call to main that failed, in the app's words; the last view stays. */
  error: string | null
  /** Why the last Reviewed, Snooze or Undo didn't happen. */
  notice: string | null
  scope: QueueScope
  query: string
  selected: string | null
  expanded: string | null
  collapsed: Record<QueueSection, boolean>
  undo: TriageUndo | null
  /** Where focus goes once the queue has rendered a change: a row, or the list when it's gone. */
  focus: { key: string | null } | null
  /** The time ages, groups and snoozes are judged at. */
  now: number
  /** The workspace's settled repositories the view was read for (taskScopeKey); undefined on opening. */
  scopeKey: string | null | undefined
  /** The view opened: nothing earlier shows until main confirms the account again. */
  open: () => void
  /** The view closed: its rows are dropped, and answers still under way with them. */
  close: () => void
  /** Reads on opening, and again when the workspace's repositories settle or change. */
  follow: (scopeKey: string | null) => void
  refresh: () => Promise<void>
  /** Sets the item aside, or brings it back, then moves focus to `focusAfter`. */
  triage: (
    account: GitHubAccount,
    item: AttentionItem,
    action: TriageAction,
    focusAfter: string | null
  ) => Promise<void>
  /** Takes the last Reviewed or Snooze back, focusing the row that came back. */
  undoTriage: () => Promise<void>
  /** Focus moved as asked; the row it reached, if any, is the selected one. */
  focused: (key: string | null) => void
  tick: (now: number) => void
  setScope: (scope: QueueScope) => void
  setQuery: (query: string) => void
  select: (key: string | null) => void
  setExpanded: (key: string | null) => void
  toggleSection: (section: QueueSection) => void
  /** Shows an item: its section open, the search cleared when it hides it, expanded and focused. */
  reveal: (key: string, section: QueueSection, clearQuery: boolean) => void
}

/** Each opening of the view; an answer for an earlier one is dropped. */
let session = 0
/** View requests in the order they were made, and the latest whose answer is shown. */
let issued = 0
let applied = 0

const DONE: Record<Exclude<TriageAction, 'clear'>, string> = {
  reviewed: 'Marked reviewed',
  'snooze-tomorrow': 'Snoozed until tomorrow',
  'snooze-week': 'Snoozed for a week'
}

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

const stale = (view: AttentionView, now: number): boolean =>
  view.status === 'ready' &&
  view.sources.some(
    (source) => source.syncedAt === null || now - Date.parse(source.syncedAt) > STALE_AFTER_MS
  )

export const useGitHubAttentionStore = create<GitHubAttentionState>((set, get) => {
  /** Applies a view, dropping a repository filter, selection or undo it no longer has. */
  const apply = (view: AttentionView): void => {
    const sources = view.status === 'ready' ? view.sources : []
    const has = (key: string | null): boolean =>
      key !== null && sources.some((source) => source.items.some((item) => item.key === key))
    const { scope, selected, expanded, undo } = get()
    const repositories = sources.flatMap((source) => source.items.map(repositoryOf))
    set({
      view,
      error: null,
      now: Date.now(),
      scope:
        scope.kind === 'repository' && !inWorkspace(scope.repository, repositories)
          ? { kind: 'all' }
          : scope,
      selected: has(selected) ? selected : null,
      expanded: has(expanded) ? expanded : null,
      undo:
        undo !== null && sources.some((source) => sameAccount(source.account, undo.account))
          ? undo
          : null
    })
  }

  /** Asks main for the view; an answer applies unless a later request's already did. */
  const request = async (call: () => Promise<AttentionView>): Promise<void> => {
    const id = ++issued
    const opened = session
    try {
      const view = await call()
      if (opened !== session || id < applied) return
      applied = id
      apply(view)
    } catch {
      // Main's message isn't shown: it could quote anything it read.
      if (opened === session && id >= applied) set({ error: 'The pull requests couldn’t be read.' })
    }
  }

  /** Reads what main has, then GitHub when that is missing or stale. */
  const readAgain = async (): Promise<void> => {
    const opened = session
    await request(() => window.desktop.readAttention())
    const { view, refreshing } = get()
    if (opened === session && view !== null && !refreshing && stale(view, Date.now()))
      await get().refresh()
  }

  return {
    view: null,
    refreshing: false,
    error: null,
    notice: null,
    scope: { kind: 'all' },
    query: '',
    selected: null,
    expanded: null,
    collapsed: { 'needs-you': false, waiting: false, quiet: true, 'set-aside': true },
    undo: null,
    focus: null,
    now: Date.now(),
    scopeKey: undefined,
    open: () => {
      get().close()
      set({ scopeKey: undefined, now: Date.now() })
    },
    close: () => {
      session++
      set({
        view: null,
        error: null,
        notice: null,
        selected: null,
        expanded: null,
        undo: null,
        focus: null
      })
    },
    follow: (scopeKey) => {
      const before = get().scopeKey
      if (scopeKey === before) return
      set({ scopeKey })
      // Until git has looked at every project the workspace's repositories aren't known: the first
      // read doesn't wait for them, and the one after they settle picks them up.
      if (before === undefined || scopeKey !== null) void readAgain()
    },
    refresh: async () => {
      set({ refreshing: true })
      try {
        await request(() => window.desktop.refreshAttention())
      } finally {
        set({ refreshing: false })
      }
    },
    triage: async (account, item, action, focusAfter) => {
      const opened = session
      const { key, title } = item
      let result
      try {
        result = await window.desktop.triageAttention({
          account,
          key,
          action,
          seen: action === 'clear' ? null : item.marks
        })
      } catch {
        if (opened === session)
          set({
            error:
              action === 'clear'
                ? 'The pull request couldn’t be returned to the queue.'
                : 'The pull request couldn’t be set aside.'
          })
        return
      }
      const { view } = get()
      // An answer for an account the view no longer shows is dropped, and its title with it.
      if (
        opened !== session ||
        view?.status !== 'ready' ||
        !view.sources.some((source) => sameAccount(source.account, account))
      )
        return
      if (result.status !== 'done') {
        set({
          notice:
            result.status === 'changed'
              ? `“${title}” has news since it was shown, so nothing changed; it shows as it is now.`
              : 'gh isn’t signed in to that account now, or the pull request left the queue; nothing changed.'
        })
        void readAgain()
        return
      }
      const sources = view.sources.map((source) =>
        sameAccount(source.account, account) ? { ...source, triage: result.triage } : source
      )
      set({
        view: { ...view, sources },
        now: Date.now(),
        error: null,
        notice: null,
        expanded: get().expanded === key ? null : get().expanded,
        undo: action === 'clear' ? null : { account, key, title, done: DONE[action] },
        focus: { key: focusAfter }
      })
    },
    undoTriage: async () => {
      const { undo, view } = get()
      if (undo === null || view?.status !== 'ready') return
      const item = view.sources
        .find((source) => sameAccount(source.account, undo.account))
        ?.items.find((each) => each.key === undo.key)
      if (item !== undefined) await get().triage(undo.account, item, 'clear', undo.key)
    },
    focused: (key) => set({ focus: null, ...(key === null ? {} : { selected: key }) }),
    tick: (now) => set({ now }),
    setScope: (scope) => set({ scope }),
    setQuery: (query) => set({ query }),
    select: (key) => set({ selected: key }),
    setExpanded: (key) => set({ expanded: key, ...(key === null ? {} : { selected: key }) }),
    toggleSection: (section) =>
      set((state) => ({
        collapsed: { ...state.collapsed, [section]: !state.collapsed[section] }
      })),
    reveal: (key, section, clearQuery) =>
      set((state) => ({
        query: clearQuery ? '' : state.query,
        collapsed: { ...state.collapsed, [section]: false },
        selected: key,
        expanded: key,
        focus: { key }
      }))
  }
})

/** The parts of the GitHub view on screen (its panel, its main area): they share one opening. */
let users = 0
let clock: ReturnType<typeof setInterval> | null = null

/**
 * Opens the view while a part of it is on screen and closes it after. Its clock runs meanwhile,
 * and it follows the workspace's settled repositories, not every commit or branch switch.
 */
export function useAttentionView(): void {
  const scopeKey = useTaskScopeKey()
  useEffect(() => {
    if (users++ === 0) {
      useGitHubAttentionStore.getState().open()
      clock = setInterval(() => useGitHubAttentionStore.getState().tick(Date.now()), CLOCK_MS)
    }
    return () => {
      if (--users > 0) return
      if (clock !== null) clearInterval(clock)
      clock = null
      useGitHubAttentionStore.getState().close()
    }
  }, [])
  useEffect(() => {
    useGitHubAttentionStore.getState().follow(scopeKey)
  }, [scopeKey])
}
