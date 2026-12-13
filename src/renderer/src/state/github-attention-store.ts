import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { repositoryOf, type QueueScope } from '../../../shared/github-attention'
import type {
  AttentionGroup,
  AttentionView,
  GitHubAccount,
  TriageAction
} from '../../../shared/github-attention-api'

/** A queue read longer ago than this is read again when the GitHub view opens. */
const STALE_AFTER_MS = 5 * 60_000

export type QueueSection = AttentionGroup | 'set-aside'

/** The last Reviewed or Snooze, which Undo takes back. */
type TriageUndo = { account: GitHubAccount; key: string; title: string; done: string }

type GitHubAttentionState = {
  view: AttentionView | null
  refreshing: boolean
  /** A call to main that failed; the last view stays. */
  error: string | null
  scope: QueueScope
  query: string
  selected: string | null
  expanded: string | null
  collapsed: Record<QueueSection, boolean>
  undo: TriageUndo | null
  /** The time set-aside items are judged at: when the queue was last read or changed. */
  now: number
  /** Shows what was read last, then reads GitHub again when that is missing or stale. */
  open: () => Promise<void>
  /** Reads the accounts and the workspace's repositories again; GitHub only when the queue is stale. */
  reload: () => Promise<void>
  refresh: () => Promise<void>
  triage: (
    account: GitHubAccount,
    key: string,
    action: TriageAction,
    title: string
  ) => Promise<void>
  undoTriage: () => Promise<void>
  setScope: (scope: QueueScope) => void
  setQuery: (query: string) => void
  select: (key: string | null) => void
  setExpanded: (key: string | null) => void
  toggleSection: (section: QueueSection) => void
}

/** Every request bumps it; an answer applies only when nothing was asked since, so none overwrites a newer one. */
let latestRequest = 0

const DONE: Record<Exclude<TriageAction, 'clear'>, string> = {
  reviewed: 'Marked reviewed',
  'snooze-tomorrow': 'Snoozed until tomorrow',
  'snooze-week': 'Snoozed for a week'
}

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
        scope.kind === 'repository' && !repositories.includes(scope.repository)
          ? { kind: 'all' }
          : scope,
      selected: has(selected) ? selected : null,
      expanded: has(expanded) ? expanded : null,
      undo:
        undo !== null &&
        sources.some(
          (source) =>
            source.account.host === undo.account.host && source.account.login === undo.account.login
        )
          ? undo
          : null
    })
  }

  const request = async (call: () => Promise<AttentionView>): Promise<boolean> => {
    const id = ++latestRequest
    try {
      const view = await call()
      if (id === latestRequest) apply(view)
      return id === latestRequest
    } catch (error) {
      if (id === latestRequest) set({ error: mainErrorMessage(error) })
      return false
    }
  }

  /** Reads what main has, then GitHub when that is missing or stale, whichever read applied last. */
  const readAgain = async (): Promise<void> => {
    await request(() => window.desktop.readAttention())
    const { view, refreshing } = get()
    if (view !== null && !refreshing && stale(view, Date.now())) await get().refresh()
  }

  return {
    view: null,
    refreshing: false,
    error: null,
    scope: { kind: 'all' },
    query: '',
    selected: null,
    expanded: null,
    collapsed: { 'needs-you': false, waiting: false, quiet: true, 'set-aside': true },
    undo: null,
    now: Date.now(),
    open: () => readAgain(),
    reload: async () => {
      if (!get().refreshing) await readAgain()
    },
    refresh: async () => {
      set({ refreshing: true })
      try {
        await request(() => window.desktop.refreshAttention())
      } finally {
        set({ refreshing: false })
      }
    },
    triage: async (account, key, action, title) => {
      try {
        const triage = await window.desktop.triageAttention({ account, key, action })
        const { view } = get()
        if (view?.status !== 'ready') return
        const sources = view.sources.map((source) =>
          source.account.host === account.host && source.account.login === account.login
            ? { ...source, triage }
            : source
        )
        set({
          view: { ...view, sources },
          now: Date.now(),
          error: null,
          expanded: get().expanded === key ? null : get().expanded,
          undo: action === 'clear' ? null : { account, key, title, done: DONE[action] }
        })
      } catch (error) {
        set({ error: mainErrorMessage(error) })
      }
    },
    undoTriage: async () => {
      const { undo } = get()
      if (undo === null) return
      await get().triage(undo.account, undo.key, 'clear', undo.title)
      set({ selected: undo.key })
    },
    setScope: (scope) => set({ scope }),
    setQuery: (query) => set({ query }),
    select: (key) => set({ selected: key }),
    setExpanded: (key) => set({ expanded: key, ...(key === null ? {} : { selected: key }) }),
    toggleSection: (section) =>
      set((state) => ({
        collapsed: { ...state.collapsed, [section]: !state.collapsed[section] }
      }))
  }
})
