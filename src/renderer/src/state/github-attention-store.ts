import { useEffect } from 'react'
import { create } from 'zustand'
import {
  attentionStale,
  authoredPrivacy,
  type ConfirmedIdentity,
  nextIdentity,
  type ItemFilter,
  keptScope,
  repositoryOf,
  type QueueScope,
  viewersOf
} from '../../../shared/github-attention'
import type {
  AttentionGroup,
  AttentionItem,
  AttentionSource,
  AttentionView,
  AuthoredListing,
  AuthoredResult,
  AuthoredState,
  GitHubAccount,
  IssueDetailsResult,
  TrackingRequest,
  TrackingResult,
  TriageAction,
  VisibilityRequest
} from '../../../shared/github-attention-api'
import type { RepositoryHealthView } from '../../../shared/repository-health-api'
import { confirmedView } from '../../../shared/repository-overview'
import { useTaskScopeKey } from './task-board-store'

/** How often ages, Quiet and snoozes are judged again while the view is open; GitHub isn't read. */
const CLOCK_MS = 60_000

export type QueueSection = AttentionGroup | 'set-aside'

/** The GitHub view's two destinations: the queue of what needs the user, and the overview. */
export type GitHubDestination = 'attention' | 'repositories'

/** Issues' two views: others' issues on tracked repositories, or the user's own, anywhere. */
type IssuesView = 'incoming' | 'authored'

/** Created by me for one account: what main listed, kept only while Created by me shows. */
export type AuthoredRead = {
  account: GitHubAccount
  listing: AuthoredListing | null
  reading: boolean
  /**
   * Why the latest read didn't list them, in the app's words. A failed Load more keeps the pages
   * read before; a failed listing from the start (a refresh, another state) shows none.
   */
  problem: string | null
}

/**
 * The last change Undo takes back, for the account it was made for: a Reviewed or Snooze (its
 * triage cleared), or an ignore, hide or restore (the request that reverses it).
 */
type AttentionUndo = {
  account: GitHubAccount
  /** The accounts' generation it was made under: another one has nothing to take back. */
  generation: number
  title: string
  done: string
  revert:
    | { kind: 'triage'; key: string }
    | { kind: 'visibility'; request: VisibilityRequest; focus: { key: string | null } | null }
}

/** What a visibility change says when it is done, what reverses it, and where focus goes. */
export type VisibilityEffect = {
  title: string
  done: string
  undo: VisibilityRequest | null
  /** A row, or the list when null; focus stays where it is without one (in a dialog). */
  focusAfter: { key: string | null } | null
  /** Where a refusal shows: the queue's notice, or the Ignored and hidden list it came from. */
  report: 'queue' | 'list'
}

type GitHubAttentionState = {
  /** What main read for the accounts gh confirmed; null until it answers for this opening. */
  view: AttentionView | null
  refreshing: boolean
  /** A call to main that failed, in the app's words; the last view stays. */
  error: string | null
  /** Why the last Reviewed, Snooze, ignore, hide, restore or Undo didn't happen. */
  notice: string | null
  /** A change is waiting for main to confirm the account: no other starts meanwhile. */
  pending: boolean
  /** The list of ignored items and hidden repositories is open. */
  restoring: boolean
  /** Why the list's last Restore didn't happen, shown in the list. */
  restoreNotice: string | null
  setRestoring: (restoring: boolean) => void
  destination: GitHubDestination
  /**
   * Manage repositories shows in the main area, over the destination, which Back shows again as it
   * was: not a destination of its own. Ends with the view.
   */
  managing: boolean
  /**
   * The repository Manage repositories was opened for, from its row: its account is chosen and its
   * name searched, when gh still confirms that account. Nothing is changed for it unasked.
   */
  manageTarget: { account: GitHubAccount; repository: string } | null
  /** Shared by both destinations; the filter, search and selection are Attention's own. */
  scope: QueueScope
  filter: ItemFilter
  /** Show only Dependabot alerts: a view of this window only, never part of what a brief takes. */
  security: boolean
  query: string
  /**
   * Security's own search: it may name a private package or advisory, so it is never the queue's
   * search, and it lasts only while Security shows (cleared on entering and leaving it).
   */
  securityQuery: string
  issues: IssuesView
  authoredState: AuthoredState
  /** Hide the user's own issues identified as workflow tasks; uncertain ones always show. */
  hideTasks: boolean
  /** Created by me's own search, like Security's: never the queue's, gone on leaving it. */
  authoredQuery: string
  /** By {@link accountId}; empty unless Created by me shows. */
  authored: Record<string, AuthoredRead>
  /** The scope Created by me widened to every repository, given back on leaving it. */
  scopeBefore: QueueScope | null
  /** The verified accounts Created by me's search and narrowing were made under (`viewersOf`). */
  authoredViewers: string | null
  /** Created by me's Refresh is asking gh for the accounts again, before it lists their issues. */
  authoredChecking: boolean
  /** Issues' details by {@link detailsKey}, as read on expanding them; dropped with each view applied. */
  details: Record<string, IssueDetailsResult | 'reading'>
  /** Counts the views applied: details read for an earlier one are dropped when they arrive. */
  generation: number
  selected: string | null
  expanded: string | null
  /** Sections the user opened or closed; the others are as {@link defaultCollapsed} has them. */
  collapsed: Partial<Record<QueueSection, boolean>>
  undo: AttentionUndo | null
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
  /**
   * Drops at once what gh no longer confirms, by what a read of the default branches just found
   * (an account signed out of, a host gone, another account signed in to), with the scope,
   * selection and details that were its; then reads main's view again, once for each change.
   */
  reconcile: (health: RepositoryHealthView) => void
  /** Sets the item aside, or brings it back, then moves focus to `focusAfter`. */
  triage: (
    account: GitHubAccount,
    item: AttentionItem,
    action: TriageAction,
    focusAfter: string | null
  ) => Promise<void>
  /**
   * Ignores an item or hides a repository, or brings one back, for the account; then focuses
   * `effect.focusAfter`. True when it was done.
   */
  changeVisibility: (request: VisibilityRequest, effect: VisibilityEffect) => Promise<boolean>
  /** Takes the last change back, focusing what came back. */
  undoTriage: () => Promise<void>
  /** Focus moved as asked; the row it reached, if any, is the selected one. */
  focused: (key: string | null) => void
  /** Reads an issue's whole body and comments, once per opening. */
  readDetails: (account: GitHubAccount, key: string) => Promise<void>
  /**
   * Tracks a repository for the account, stops or restores it, then reads main's view again; null
   * when the view closed meanwhile.
   */
  changeTracking: (
    account: GitHubAccount,
    repository: string,
    change: TrackingRequest['change']
  ) => Promise<TrackingResult | null>
  /** Opens Manage repositories, or leaves it; `target` names the repository it is opened for. */
  setManaging: (managing: boolean, target?: { account: GitHubAccount; repository: string }) => void
  tick: (now: number) => void
  setDestination: (destination: GitHubDestination) => void
  setScope: (scope: QueueScope) => void
  setFilter: (filter: ItemFilter) => void
  setSecurity: () => void
  setQuery: (query: string) => void
  /** Incoming, or Created by me: listed from GitHub on entering, forgotten on leaving. */
  setIssues: (issues: IssuesView) => void
  setAuthoredState: (state: AuthoredState) => void
  setHideTasks: (hide: boolean) => void
  setAuthoredQuery: (query: string) => void
  /** Lists every account's own issues again from the start. */
  listAuthored: () => void
  /** Asks gh which accounts are signed in again, then lists their own issues from the start. */
  refreshAuthored: () => Promise<void>
  /** Reads the next page of the account's latest listing. */
  moreAuthored: (account: GitHubAccount) => Promise<void>
  setSecurityQuery: (query: string) => void
  select: (key: string | null) => void
  setExpanded: (key: string | null) => void
  /** The user opened or closed a section that was `shown` or not: their choice is kept. */
  toggleSection: (section: QueueSection, shown: boolean) => void
  /**
   * Shows an item: its section open, the search cleared and every kind shown when they hide it,
   * expanded and focused.
   */
  reveal: (
    key: string,
    section: QueueSection,
    hidden: { clearQuery: boolean; showAll: boolean }
  ) => void
}

/** Whether Created by me shows: Issues, not Security, with the user's own picked. */
export const showsAuthored = (
  state: Pick<GitHubAttentionState, 'filter' | 'security' | 'issues'>
): boolean => state.filter === 'issues' && !state.security && state.issues === 'authored'

/**
 * Whether the ordinary queue shows, where Ignore, Hide, their Undo and Ignored and hidden belong:
 * Attention, not Security, Created by me or Manage repositories over it.
 */
export const showsOrdinaryQueue = (
  state: Pick<GitHubAttentionState, 'destination' | 'filter' | 'security' | 'issues' | 'managing'>
): boolean =>
  state.destination === 'attention' && !state.security && !state.managing && !showsAuthored(state)

/**
 * What Attention's Refresh does now, said the same in the header and the side panel: Created by
 * me's is busy from asking gh for the accounts until every listing it starts has answered. Under
 * Manage repositories it reads what tracking is about, never the user's own issues.
 */
export function attentionRefresh(
  state: Pick<
    GitHubAttentionState,
    'filter' | 'security' | 'issues' | 'refreshing' | 'authoredChecking' | 'authored' | 'managing'
  >
): { busy: boolean; status: string; tip: string } {
  if (!showsAuthored(state) || state.managing)
    return {
      busy: state.refreshing,
      status: 'Reading GitHub…',
      tip: 'Read your pull requests and incoming issues from GitHub again'
    }
  return {
    busy: state.authoredChecking || Object.values(state.authored).some((read) => read.reading),
    status: state.authoredChecking ? 'Checking your GitHub account…' : 'Reading your issues…',
    tip: 'Check your GitHub account, then read the issues you opened again'
  }
}

/** Each opening of the view; an answer for an earlier one is dropped. */
let session = 0

type TrackingForget = (account: GitHubAccount, repository: string) => void
/** What the health and alert stores forget of a repository whose tracking main changed. */
const trackingForgets: TrackingForget[] = []

/**
 * Has a store forget what it shows of a repository, and answers asked for before, as soon as main
 * answers a tracking change of it: main forgot it then, done or not.
 */
export function onTrackingAnswered(forget: TrackingForget): void {
  trackingForgets.push(forget)
}

/** The accounts the view confirms: a change asked for under another generation is dropped. */
let identity: ConfirmedIdentity = { key: 'none', generation: 0 }
/**
 * What a change main confirmed made, by account, over views read before it (request ids up to
 * `after`): their answers still apply, with this account's ignore rules or triage as changed.
 */
const newer = new Map<
  string,
  { after: number; patch: Partial<Pick<AttentionSource, 'visibility' | 'triage'>> }
>()
/** The last view {@link GitHubAttentionState.reconcile} made, so the same change reads main once. */
let reconciled: string | null = null

/** Each time Created by me shows; an answer for an earlier showing is dropped. */
let authoredRun = 0
/** The latest listing request per account; an earlier one's answer is dropped. */
const authoredLatest = new Map<string, number>()
let authoredCalls = 0

export const accountId = (account: GitHubAccount): string => `${account.host} ${account.login}`

/** An issue's details belong to the account they were read for, not only to the issue's key. */
export const detailsKey = (account: GitHubAccount, key: string): string =>
  `${account.host} ${account.login} ${key}`
/** View requests in the order they were made, and the latest whose answer is shown. */
let issued = 0
let applied = 0
/** Counts refreshes asked for: only the latest one's end clears `refreshing`. */
let refreshes = 0

/** Sections closed until the user opens them; Quiet opens of itself when nothing else shows. */
export const defaultCollapsed: Record<QueueSection, boolean> = {
  'needs-you': false,
  waiting: false,
  quiet: true,
  uncertain: false,
  'set-aside': true
}

const DONE: Record<Exclude<TriageAction, 'clear'>, string> = {
  reviewed: 'Marked reviewed',
  'snooze-tomorrow': 'Snoozed until tomorrow',
  'snooze-week': 'Snoozed for a week'
}

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

/** A view read before a change, with what the change made for its account. */
function withNewer(view: AttentionView, id: number): AttentionView {
  if (view.status !== 'ready' || newer.size === 0) return view
  const sources = view.sources.map((source) => {
    const change = newer.get(accountKey(source.account))
    return change !== undefined && id <= change.after ? { ...source, ...change.patch } : source
  })
  // A view read after a change holds it already.
  for (const [key, change] of newer) if (change.after < id) newer.delete(key)
  return { ...view, sources }
}

const stale = (view: AttentionView, now: number): boolean =>
  view.status === 'ready' && attentionStale(view.sources, now)

/** `host/owner/repo` of every repository the ordinary views know: never one only Created by me lists. */
const ordinaryRepositories = (view: AttentionView | null): string[] =>
  view?.status !== 'ready'
    ? []
    : view.sources.flatMap((source) => [
        ...source.items.map(repositoryOf),
        ...source.incoming.repositories.map((each) => `${source.account.host}/${each.repository}`),
        // Repositories lists every owned repository, also those Attention has nothing from.
        ...source.incoming.owned.map((each) => `${source.account.host}/${each.repository}`)
      ])

export const useGitHubAttentionStore = create<GitHubAttentionState>((set, get) => {
  const authoredShows = (): boolean => showsAuthored(get())

  /**
   * What leaving Created by me leaves behind: none of its rows, search or details, here or in main,
   * and the scope it widened given back.
   */
  const leftAuthored = (): Partial<GitHubAttentionState> => {
    const { issues, scopeBefore, scope, authored, view } = get()
    if (issues === 'incoming' && Object.keys(authored).length === 0) return {}
    authoredRun++
    authoredLatest.clear()
    void window.desktop.forgetAuthoredIssues().catch(() => undefined)
    return {
      issues: 'incoming',
      authored: {},
      authoredQuery: '',
      hideTasks: false,
      scopeBefore: null,
      authoredViewers: null,
      authoredChecking: false,
      // A repository only Created by me listed never narrows the other views.
      scope: keptScope(
        issues === 'authored' && scopeBefore !== null ? scopeBefore : scope,
        ordinaryRepositories(view)
      ),
      // Its rows' keys and details go with it.
      selected: null,
      expanded: null,
      details: {},
      generation: get().generation + 1
    }
  }

  /** Lists the account's own issues from the start, or reads its listing's next page. */
  const readAuthored = async (account: GitHubAccount, more: boolean): Promise<void> => {
    const id = accountId(account)
    const before = get().authored[id]
    const continuing = more ? (before?.listing?.listing ?? null) : null
    if (more && continuing === null) return
    const run = authoredRun
    const opened = session
    const mine = ++authoredCalls
    authoredLatest.set(id, mine)
    set((state) => ({
      // Listed again from the start: what was selected, expanded or read of the earlier listing goes.
      ...(more
        ? {}
        : {
            selected: null,
            expanded: null,
            details: {},
            generation: state.generation + 1
          }),
      authored: {
        ...state.authored,
        [id]: {
          account,
          listing: more ? (before?.listing ?? null) : null,
          reading: true,
          problem: null
        }
      }
    }))
    let result: AuthoredResult
    try {
      result = await window.desktop.readAuthoredIssues({
        account,
        state: get().authoredState,
        more: continuing
      })
    } catch {
      result = { status: 'failed', message: 'Your issues couldn’t be read.' }
    }
    const current = get().authored[id]
    // Left, closed, another account or a later read meanwhile: this answer is not shown.
    if (run !== authoredRun || opened !== session || authoredLatest.get(id) !== mine) return
    if (current === undefined) return
    const next: AuthoredRead =
      result.status === 'read'
        ? { account, listing: result.listing, reading: false, problem: null }
        : result.status === 'unavailable'
          ? {
              account,
              listing: null,
              reading: false,
              problem:
                'gh couldn’t confirm this account just now, so its issues were cleared. Refresh to read them again.'
            }
          : result.status === 'stale'
            ? more
              ? { ...current, reading: false }
              : {
                  ...current,
                  reading: false,
                  problem: 'Reading your issues was interrupted. Refresh to read them again.'
                }
            : { ...current, reading: false, problem: result.message }
    set((state) => ({ authored: { ...state.authored, [id]: next } }))
    // Unconfirmed, or nothing listed after a failure: what it showed and was narrowed to goes too.
    settle(result.status === 'unavailable' || (result.status === 'failed' && !more))
    if (result.status === 'unavailable') void request(() => window.desktop.readAttention())
    // Main no longer holds the listing being continued: it is listed again from the start.
    if (result.status === 'stale' && more) void readAuthored(account, false)
  }

  /**
   * Created by me's search and narrowing after its listings changed: `lost` clears the search, the
   * selection, details and a narrowing to a repository no listing left has; otherwise they stay
   * only under the same verified accounts, and a narrowing only while it is still listed.
   */
  const settle = (lost: boolean): void => {
    const state = get()
    const reads = Object.values(state.authored)
    const own = reads.flatMap((read) => (read.listing?.items ?? []).map(repositoryOf))
    const ordinary = ordinaryRepositories(state.view)
    if (lost) {
      set({
        authoredQuery: '',
        selected: null,
        expanded: null,
        details: {},
        generation: state.generation + 1,
        scope: keptScope(state.scope, [...ordinary, ...own])
      })
      return
    }
    const privacy = authoredPrivacy(
      {
        viewers: state.authoredViewers,
        query: state.authoredQuery,
        scope: state.scope,
        scopeBefore: state.scopeBefore
      },
      state.view,
      ordinary,
      own,
      reads.length > 0 && reads.every((read) => !read.reading)
    )
    set({
      authoredViewers: privacy.viewers,
      authoredQuery: privacy.query,
      scope: privacy.scope,
      scopeBefore: privacy.scopeBefore
    })
  }

  /** Applies a view, dropping a repository filter, selection or undo it no longer has. */
  const apply = (view: AttentionView): void => {
    const sources = view.status === 'ready' ? view.sources : []
    const { scope, selected, expanded, undo, authored, manageTarget } = get()
    // An account gh no longer confirms takes its own issues with it, and their search.
    const kept = Object.entries(authored).filter(([, each]) =>
      sources.some((source) => sameAccount(source.account, each.account))
    )
    const has = (key: string | null): boolean =>
      key !== null &&
      (sources.some((source) => source.items.some((item) => item.key === key)) ||
        kept.some(([, each]) => each.listing?.items.some((item) => item.key === key) === true))
    const before = identity.generation
    identity = nextIdentity(identity, view)
    // Other accounts, or the same ones confirmed again: nothing asked for before applies to them.
    const confirmedAgain = identity.generation !== before
    if (confirmedAgain) newer.clear()
    const repositories = ordinaryRepositories(view)
    const { scopeBefore, authoredViewers, authoredQuery } = get()
    // Created by me's search and narrowing: under the exact same verified accounts only.
    const privacy = authoredShows()
      ? authoredPrivacy(
          { viewers: authoredViewers, query: authoredQuery, scope, scopeBefore },
          view,
          repositories,
          kept.flatMap(([, each]) => (each.listing?.items ?? []).map(repositoryOf)),
          kept.length > 0 && kept.every(([, each]) => !each.reading)
        )
      : {
          viewers: null,
          query: authoredQuery,
          scope: keptScope(scope, repositories),
          scopeBefore: scopeBefore === null ? null : keptScope(scopeBefore, repositories)
        }
    set({
      view,
      error: null,
      now: Date.now(),
      scope: privacy.scope,
      scopeBefore: privacy.scopeBefore,
      authoredViewers: privacy.viewers,
      authoredQuery: privacy.query,
      selected: has(selected) ? selected : null,
      expanded: has(expanded) ? expanded : null,
      // The repository Manage was opened for goes with its account: a returning one isn't told it.
      manageTarget:
        manageTarget !== null &&
        sources.some((source) => sameAccount(source.account, manageTarget.account))
          ? manageTarget
          : null,
      undo:
        undo !== null &&
        !confirmedAgain &&
        sources.some((source) => sameAccount(source.account, undo.account))
          ? undo
          : null,
      ...(confirmedAgain
        ? { pending: false, notice: null, restoring: false, restoreNotice: null, focus: null }
        : {}),
      // What was read may have changed, or be another account's: an expanded issue reads its
      // details again, and answers to reads under way are dropped.
      details: {},
      generation: get().generation + 1,
      authored: Object.fromEntries(kept)
    })
    // Not under Manage repositories: Back lists them (see setManaging).
    if (authoredShows() && !get().managing)
      for (const { account } of sources)
        if (get().authored[accountId(account)] === undefined) void readAuthored(account, false)
  }

  /** Asks main for the view; an answer applies unless a later request's already did. */
  const request = async (call: () => Promise<AttentionView>): Promise<void> => {
    const id = ++issued
    const opened = session
    try {
      const view = await call()
      if (opened !== session || id < applied) return
      applied = id
      apply(withNewer(view, id))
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
    destination: 'attention',
    managing: false,
    manageTarget: null,
    scope: { kind: 'all' },
    filter: 'all',
    security: false,
    query: '',
    securityQuery: '',
    issues: 'incoming',
    authoredState: 'open',
    hideTasks: false,
    authoredQuery: '',
    authored: {},
    scopeBefore: null,
    authoredViewers: null,
    authoredChecking: false,
    details: {},
    generation: 0,
    selected: null,
    expanded: null,
    pending: false,
    restoring: false,
    restoreNotice: null,
    setRestoring: (restoring) => set({ restoring, restoreNotice: null }),
    collapsed: {},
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
      identity = { key: 'closed', generation: identity.generation + 1 }
      newer.clear()
      // Created by me's private search, rows and scope go first; the scope it gives back is the
      // one judged next.
      const left = leftAuthored()
      const scopeAfter = left.scope ?? get().scope
      set({
        ...left,
        authoredChecking: false,
        // Nothing read confirms a repository picked before: the next opening doesn't name it.
        scope: scopeAfter.kind === 'repository' ? { kind: 'all' } : scopeAfter,
        view: null,
        refreshing: false,
        error: null,
        notice: null,
        pending: false,
        restoring: false,
        restoreNotice: null,
        selected: null,
        expanded: null,
        undo: null,
        focus: null,
        details: {},
        managing: false,
        manageTarget: null,
        generation: get().generation + 1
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
    reconcile: (health) => {
      const { view } = get()
      const confirmed = view === null ? null : confirmedView(view, health)
      if (confirmed === null) return
      apply(confirmed)
      const kept =
        confirmed.status === 'ready'
          ? confirmed.sources.map(({ account }) => `${account.host} ${account.login}`).join(',')
          : confirmed.status
      const key = `${session} ${kept}`
      if (key === reconciled) return
      reconciled = key
      void request(() => window.desktop.readAttention())
    },
    refresh: async () => {
      const mine = ++refreshes
      const opened = session
      set({ refreshing: true })
      try {
        await request(() => window.desktop.refreshAttention())
      } finally {
        // Only the latest refresh of this opening ends it: closing ended any before.
        if (mine === refreshes && opened === session) set({ refreshing: false })
      }
    },
    triage: async (account, item, action, focusAfter) => {
      // One change at a time: another waits until main has answered this one.
      if (get().pending) return
      const { generation } = identity
      const { key, title } = item
      set({ pending: true })
      let result
      try {
        result = await window.desktop.triageAttention({
          account,
          key,
          action,
          seen: action === 'clear' ? null : item.marks
        })
      } catch {
        if (generation === identity.generation)
          set({
            pending: false,
            error:
              action === 'clear'
                ? 'The pull request couldn’t be returned to the queue.'
                : 'The pull request couldn’t be set aside.',
            focus: { key }
          })
        return
      }
      // An answer for accounts the view no longer confirms as they were is dropped, title and all.
      const { view } = get()
      if (generation !== identity.generation || view?.status !== 'ready') return
      if (result.status !== 'done') {
        set({
          pending: false,
          notice:
            result.status === 'changed'
              ? `“${title}” has news since it was shown, so nothing changed; it shows as it is now.`
              : 'gh isn’t signed in to that account now, or the pull request left the queue; nothing changed.',
          focus: { key }
        })
        void readAgain()
        return
      }
      newer.set(accountKey(account), {
        after: issued,
        patch: { ...newer.get(accountKey(account))?.patch, triage: result.triage }
      })
      const sources = view.sources.map((source) =>
        sameAccount(source.account, account) ? { ...source, triage: result.triage } : source
      )
      set({
        pending: false,
        view: { ...view, sources },
        now: Date.now(),
        error: null,
        notice: null,
        expanded: get().expanded === key ? null : get().expanded,
        undo:
          action === 'clear'
            ? null
            : { account, generation, title, done: DONE[action], revert: { kind: 'triage', key } },
        focus: { key: focusAfter }
      })
    },
    changeVisibility: async (change, effect) => {
      if (get().pending) return false
      const { generation } = identity
      const { account } = change
      // Nothing changed: focus stays on an item that is still there, else goes where asked.
      const unchanged =
        effect.focusAfter !== null && change.change === 'ignore'
          ? { key: change.key }
          : effect.focusAfter
      /** A refusal, where the user asked: the queue, or the list open over it. */
      const refused = (message: string): void =>
        set(
          effect.report === 'list'
            ? { pending: false, restoreNotice: message }
            : { pending: false, notice: message, focus: unchanged }
        )
      set({ pending: true, restoreNotice: null })
      let result
      try {
        result = await window.desktop.changeVisibility(change)
      } catch {
        if (generation === identity.generation) refused('Attention couldn’t be changed.')
        return false
      }
      const { view } = get()
      // An answer for accounts the view no longer confirms as they were is dropped, labels and all.
      if (generation !== identity.generation || view?.status !== 'ready') return false
      if (result.status !== 'done') {
        refused(
          result.status === 'invalid'
            ? result.message
            : result.status === 'changed'
              ? 'What GitHub listed under that name changed since it was shown, or was read before this version of the app; nothing changed. Refresh, then try again.'
              : 'gh isn’t signed in to that account now; nothing changed.'
        )
        void readAgain()
        return false
      }
      // Views read before this change still apply, with its rules for this account.
      newer.set(accountKey(account), {
        after: issued,
        patch: { ...newer.get(accountKey(account))?.patch, visibility: result.visibility }
      })
      const sources = view.sources.map((source) =>
        sameAccount(source.account, account) ? { ...source, visibility: result.visibility } : source
      )
      const { undo } = effect
      set({
        pending: false,
        view: { ...view, sources },
        now: Date.now(),
        error: null,
        notice: null,
        restoreNotice: null,
        undo:
          undo === null
            ? null
            : {
                account,
                generation,
                title: effect.title,
                done: effect.done,
                revert: {
                  kind: 'visibility',
                  request: undo,
                  // Back where the change was made: the row that comes back, else the list.
                  focus: { key: change.change === 'ignore' ? change.key : null }
                }
              },
        focus: effect.focusAfter
      })
      return true
    },
    undoTriage: async () => {
      const { undo, view, pending } = get()
      if (undo === null || view?.status !== 'ready' || pending) return
      if (undo.generation !== identity.generation) return
      const source = view.sources.find((each) => sameAccount(each.account, undo.account))
      if (source === undefined) return
      const { revert } = undo
      if (revert.kind === 'visibility') {
        // Taking it back leaves nothing to take back in turn.
        await get().changeVisibility(revert.request, {
          title: undo.title,
          done: 'Undone',
          undo: null,
          focusAfter: revert.focus,
          report: 'queue'
        })
        return
      }
      const item = source.items.find((each) => each.key === revert.key)
      if (item !== undefined) await get().triage(undo.account, item, 'clear', revert.key)
    },
    focused: (key) => set({ focus: null, ...(key === null ? {} : { selected: key }) }),
    readDetails: async (account, key) => {
      const id = detailsKey(account, key)
      if (get().details[id] !== undefined) return
      const { generation } = get()
      set({ details: { ...get().details, [id]: 'reading' } })
      let result: IssueDetailsResult
      try {
        result = await window.desktop.readIssueDetails({ account, key })
      } catch {
        result = { status: 'failed', message: 'The issue couldn’t be read.' }
      }
      // A view applied meanwhile (a refresh, another account, the view closing) drops it.
      if (get().generation !== generation) return
      set({ details: { ...get().details, [id]: result } })
      // Main couldn't confirm the account for one of its own issues: its listing is read again,
      // which clears what it no longer may show.
      const own = get().authored[accountId(account)]
      if (
        result.status === 'unavailable' &&
        own?.listing?.items.some((item) => item.key === key) === true
      )
        void readAuthored(account, false)
    },
    changeTracking: async (account, repository, change) => {
      const opened = session
      let result: TrackingResult
      try {
        result = await window.desktop.changeTracking({ account, repository, change })
      } catch {
        result = { status: 'invalid', message: 'Tracking couldn’t be changed.' }
      }
      for (const forget of trackingForgets) forget(account, repository)
      if (opened !== session) return null
      // Main's view says what is tracked now, done or not: a stopped repository's issues are gone.
      await request(() => window.desktop.readAttention())
      if (opened !== session) return null
      // One tracked again is read, as the user asked for it; it shows unread until then.
      if (result.status === 'done' && change !== 'stop') void get().refresh()
      return result
    },
    setManaging: (managing, target) => {
      // Ignored and hidden closes with nothing to return to: Manage takes the main area.
      set({
        managing,
        manageTarget: managing ? (target ?? null) : null,
        ...(managing ? { restoring: false, restoreNotice: null } : {})
      })
      // Back to Created by me: an account confirmed meanwhile is listed, nothing else read again.
      const { view } = get()
      if (!managing && authoredShows() && view?.status === 'ready')
        for (const { account } of view.sources)
          if (get().authored[accountId(account)] === undefined) void readAuthored(account, false)
    },
    tick: (now) => set({ now }),
    setDestination: (destination) =>
      set({
        ...leftAuthored(),
        destination,
        managing: false,
        manageTarget: null,
        securityQuery: ''
      }),
    setScope: (scope) => set({ scope, managing: false, manageTarget: null }),
    setFilter: (filter) =>
      set({
        ...(filter === 'issues' && get().filter === 'issues' ? {} : leftAuthored()),
        filter,
        security: false,
        securityQuery: ''
      }),
    setSecurity: () => set({ ...leftAuthored(), security: true, securityQuery: '' }),
    setIssues: (issues) => {
      if (issues === get().issues && authoredShows() === (issues === 'authored')) return
      if (issues === 'incoming') {
        set({ ...leftAuthored(), selected: null, expanded: null })
        return
      }
      authoredRun++
      // Every repository the account can see, whatever the queue was narrowed to.
      set({
        issues,
        filter: 'issues',
        security: false,
        securityQuery: '',
        scopeBefore: get().scope,
        authoredViewers: viewersOf(get().view),
        scope: { kind: 'all' },
        authoredState: 'open',
        authoredQuery: '',
        hideTasks: false,
        authored: {},
        selected: null,
        expanded: null
      })
      get().listAuthored()
    },
    setAuthoredState: (authoredState) => {
      if (authoredState === get().authoredState) return
      // A repository only the earlier listing had doesn't narrow this one.
      set({
        authoredState,
        authored: {},
        // A check under way for the earlier state no longer leads anywhere: this listing is its own.
        authoredChecking: false,
        selected: null,
        expanded: null,
        details: {},
        generation: get().generation + 1,
        scope: keptScope(get().scope, ordinaryRepositories(get().view))
      })
      get().listAuthored()
    },
    setHideTasks: (hideTasks) => set({ hideTasks }),
    setAuthoredQuery: (authoredQuery) => set({ authoredQuery }),
    listAuthored: () => {
      const { view } = get()
      if (!authoredShows() || view?.status !== 'ready') return
      for (const { account } of view.sources) void readAuthored(account, false)
    },
    moreAuthored: (account) => readAuthored(account, true),
    refreshAuthored: async () => {
      // One at a time, from the header or the side panel: the one under way says it is reading.
      if (!authoredShows() || attentionRefresh(get()).busy) return
      const run = ++authoredRun
      authoredLatest.clear()
      // Nothing listed before shows until gh confirms the accounts again.
      set({
        authored: {},
        authoredChecking: true,
        selected: null,
        expanded: null,
        details: {},
        generation: get().generation + 1
      })
      try {
        // Without gh, or signed out, before: the view is read again, so Refresh can recover.
        await request(() => window.desktop.readAttention())
        const { view } = get()
        if (run !== authoredRun || !authoredShows() || view?.status !== 'ready') return
        for (const { account } of view.sources)
          if (get().authored[accountId(account)] === undefined) void readAuthored(account, false)
      } finally {
        // Each listing started says it is reading from here; a later state, leaving or closing
        // already ended this check.
        if (run === authoredRun) set({ authoredChecking: false })
      }
    },
    setQuery: (query) => set({ query }),
    setSecurityQuery: (securityQuery) => set({ securityQuery }),
    select: (key) => set({ selected: key }),
    setExpanded: (key) => set({ expanded: key, ...(key === null ? {} : { selected: key }) }),
    toggleSection: (section, shown) =>
      set((state) => ({ collapsed: { ...state.collapsed, [section]: shown } })),
    reveal: (key, section, { clearQuery, showAll }) =>
      set((state) => ({
        ...leftAuthored(),
        query: clearQuery ? '' : state.query,
        filter: showAll ? 'all' : state.filter,
        security: false,
        securityQuery: '',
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
