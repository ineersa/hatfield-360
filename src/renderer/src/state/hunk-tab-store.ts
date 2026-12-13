import { create } from 'zustand'
import { countedNoun } from '@/lib/counted-noun'
import { mainErrorMessage } from '@/lib/main-error-message'
import type {
  ChangeDiff,
  ChangedFile,
  HunkKind,
  PullRequestComments,
  PullRequestPublish,
  SourceControlGroup
} from '../../../shared/source-control-api'
import { useEditorTabStore } from './editor-tab-store'
import { notify } from './notification-store'
import { useShellLayoutStore } from './shell-layout-store'

/** One hunk run in a tab: its pane starts hunk itself, so a remounted pane starts a fresh one. */
export type HunkTab = {
  id: string
  kind: HunkKind
  root: string
  /** The stash, base branch or pull request number a `stash`, `branch` or `pull-request` tab shows; null for the others. */
  target: string | null
  /** What makes two tabs of a kind and root the same: the target, or more (a branch review's branch). */
  key: string | null
  /** "Review · app": what the strip shows and the tab is named by. */
  title: string
  /** Counts restarts: a new value remounts the pane, which starts hunk afresh. */
  run: number
}

/** A changed file shown in the Git view's own diff, in place of hunk's tabs. */
export type ChangeDiffView = {
  root: string
  file: ChangedFile
  diff: ChangeDiff | { status: 'loading' }
  /** Why hunk didn't show it, when it was asked to; null otherwise. */
  note: string | null
}

type HunkTabState = {
  /** In strip order, started or not; not saved: hunk starts again from the Commit panel. */
  tabs: HunkTab[]
  /** Tabs whose hunk hasn't started yet: laid out out of sight, so it starts at the real size. */
  pending: ReadonlySet<string>
  /** Always a started tab. */
  activeTabId: string | null
  /** The last launch found no hunk: the Git view shows how to install it. */
  missing: boolean
  /**
   * Tabs being closed whose hunk holds review notes, waiting on the user to close them anyway;
   * `publish` is the one pull request tab among them, whose notes can go to GitHub instead.
   */
  withNotes: { ids: string[]; count: number; publish: string | null } | null
  /** By pull request tab id: its GitHub discussion in hunk, and whether its notes are being posted. */
  gitHub: Readonly<Record<string, TabGitHub>>
  /**
   * The Git view's own diff of one changed file: shown without hunk, for an untracked file (which
   * hunk's review leaves out), or when hunk couldn't show the file.
   */
  changeDiff: ChangeDiffView | null
  /**
   * Shows a changed file's diff: in the root's Review tab (opened for it when there is none), or
   * in the Git view's own diff without hunk. The hunk tab doesn't take the keys from the list.
   */
  showChange: (root: string, name: string, file: ChangedFile) => void
  closeChangeDiff: () => void
  /**
   * The Commit panel read the working trees again: the Git view's own diff reads its file again,
   * or closes once the file has no changes left.
   */
  followStatus: (groups: readonly SourceControlGroup[]) => void
  /**
   * Shows the root's tab of that kind and target, opening one (shown once hunk runs) when there is
   * none. `target.label` ends the tab's title.
   */
  open: (
    kind: HunkKind,
    root: string,
    name: string,
    target?: { id: string; label: string; key?: string }
  ) => void
  /** hunk runs in the tab: the strip shows it, chosen. */
  started: (id: string) => void
  /** No hunk on the user's PATH: the tab goes and the install steps show. */
  hunkMissing: (id: string) => void
  /** hunk couldn't be started: the tab goes and the reason is a notification. */
  startFailed: (id: string, error: unknown) => void
  /** Removes the tab; its hunk ends as the tab unmounts, and its review notes with it. */
  closeTab: (id: string) => void
  /** The terminal a tab's hunk runs in, once started. */
  attachTerminal: (id: string, terminalId: string) => void
  /**
   * The user closes tabs: those whose hunk holds notes wait for `withNotes` to be answered, as
   * hunk keeps notes only while it runs; the rest close.
   */
  requestClose: (ids: readonly string[]) => Promise<void>
  /** Closes the tabs that hold notes (or keeps them, with `close: false`). */
  settleNotes: (close: boolean) => void
  /** How many notes closing the tab would lose: on a pull request tab, those not on GitHub. */
  notesIn: (id: string) => Promise<number>
  /** Loads a pull request tab's GitHub discussion into its hunk afresh. */
  loadGitHub: (id: string) => Promise<void>
  /** Posts a pull request tab's notes to GitHub; true when all of them went and none are left. */
  publishToGitHub: (id: string) => Promise<boolean>
  /** Publishes the pull request tab's notes that `withNotes` holds, then closes those tabs. */
  publishAndClose: () => Promise<void>
  /**
   * Starts the root's Log tab's hunk afresh, in place: `hunk log` reads the history once, so a
   * commit, pull, switch or other ref change would otherwise not show. Review watches on its own.
   */
  reloadLog: (root: string) => void
  activateTab: (id: string) => void
  dismissMissing: () => void
}

const KIND_LABEL: Record<HunkKind, string> = {
  review: 'Review',
  log: 'Log',
  stash: 'Stash',
  branch: 'Branch',
  'pull-request': 'Pull Request'
}

/** The root's tab of that kind and key (its target, unless it was opened with one), if one is open or opening. */
export function tabFor(
  tabs: readonly HunkTab[],
  kind: HunkKind,
  root: string,
  key: string | null = null
): HunkTab | undefined {
  return tabs.find((tab) => tab.kind === kind && tab.root === root && tab.key === key)
}

export type TabGitHub = {
  comments: PullRequestComments | { status: 'loading' }
  publishing: boolean
}

/** Notes publishing left in hunk. */
const left = (unplaced: number) =>
  unplaced === 0
    ? ''
    : ` ${countedNoun(unplaced, 'note')} ${unplaced === 1 ? 'is' : 'are'} empty or not on a line, and ${unplaced === 1 ? 'stays' : 'stay'} in hunk.`

/** What the user is told once publishing ends. */
function publishedNotice(number: string, result: PullRequestPublish): void {
  if (result.status === 'published')
    notify({
      severity: 'info',
      title: `Published to #${number}`,
      body: `${countedNoun(result.posted, 'comment')} posted.${left(result.unplaced)}`
    })
  else if (result.status === 'nothing')
    notify({
      severity: 'info',
      title: 'Nothing to publish',
      body: `Write a note in hunk with c, or R to reply to a comment.${left(result.unplaced)}`
    })
  else
    notify({
      severity: 'error',
      title: `Couldn't publish to #${number}`,
      body:
        result.posted === 0
          ? result.message
          : `${result.posted} posted, the rest stay in hunk. ${result.message}`
    })
}

/** By tab id: the terminal its hunk runs in. Not state: nothing is drawn from it. */
const terminals = new Map<string, string>()

/** By Review tab id still starting: the changed file it was opened to show, as its hunk starts. */
const requestedFiles = new Map<string, ChangedFile>()

/** The changed file a starting Review tab's hunk shows first, if it was opened for one. */
export const requestedFileOf = (id: string): string | undefined => requestedFiles.get(id)?.path

/** Tabs to show without giving their hunk the keys, as when a changed file is chosen in the list. */
const quietTabs = new Set<string>()

/** Whether the tab is being shown quietly: true once, when it is. */
export const takeQuietShow = (id: string): boolean => quietTabs.delete(id)

/** The terminal a tab's hunk runs in, once started. */
/** `o` (Open in Hatfield) in a hunk tab shows the file in the editor, at the line hunk marks. */
export const connectHunkOpen = (): (() => void) =>
  window.desktop.subscribeHunkOpen(({ path, line }) => {
    useShellLayoutStore.getState().showFiles()
    useEditorTabStore.getState().open(path, { line, start: 0, end: 0, focus: true })
  })

/** The hunk tabs that run hunk, with their terminals: the shown one first, then in strip order. */
export function runningHunkTabs(): { tabId: string; terminalId: string }[] {
  const { tabs, activeTabId } = useHunkTabStore.getState()
  return tabs
    .toSorted((a, b) => Number(b.id === activeTabId) - Number(a.id === activeTabId))
    .flatMap((tab) => {
      const terminalId = terminals.get(tab.id)
      return terminalId === undefined ? [] : [{ tabId: tab.id, terminalId }]
    })
}

export const hunkTerminalOf = (id: string): string | undefined => terminals.get(id)

/** The notes a tab's hunk holds; 0 when it can't say, so the tab closes as before. */
async function notesIn(id: string): Promise<number> {
  const terminalId = terminals.get(id)
  if (terminalId === undefined) return 0
  return window.desktop.hunkNoteCount(terminalId).catch(() => 0)
}

/** A failed call to main, as the bar shows it. */
const failedCall = (error: unknown): PullRequestComments => ({
  status: 'failed',
  message: mainErrorMessage(error)
})

const without = (set: ReadonlySet<string>, id: string): ReadonlySet<string> =>
  new Set([...set].filter((each) => each !== id))

export const useHunkTabStore = create<HunkTabState>((set, get) => {
  /** Counts changed files asked for: an answer for one asked for before is dropped. */
  let changeRequests = 0
  /** hunk navigations, one at a time: a later choice never ends up behind an earlier one. */
  let navigations: Promise<unknown> = Promise.resolve()
  const showBuiltIn = (
    root: string,
    file: ChangedFile,
    note: string | null,
    reload = false
  ): void => {
    const request = ++changeRequests
    // Read again, the diff stays until the new one is in.
    if (!reload) set({ changeDiff: { root, file, note, diff: { status: 'loading' } } })
    void window.desktop
      .getChangeDiff(root, file.path)
      .catch((error: unknown): ChangeDiff => ({
        status: 'unavailable',
        reason: mainErrorMessage(error)
      }))
      .then((diff) =>
        set((state) =>
          request === changeRequests && state.changeDiff !== null
            ? { changeDiff: { ...state.changeDiff, diff } }
            : state
        )
      )
  }
  const remove = (id: string): void => {
    terminals.delete(id)
    requestedFiles.delete(id)
    quietTabs.delete(id)
    set((state) => {
      if (!(id in state.gitHub)) return state
      const { [id]: _gone, ...gitHub } = state.gitHub
      return { gitHub }
    })
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id)
      if (index === -1) return state
      const tabs = state.tabs.filter((tab) => tab.id !== id)
      const pending = without(state.pending, id)
      // The started neighbour to the left takes over, as in browsers and IDEs.
      const shown = (list: HunkTab[]) => list.filter((tab) => !pending.has(tab.id))
      const neighbour = shown(state.tabs.slice(0, index)).at(-1) ?? shown(tabs)[0]
      return {
        tabs,
        pending,
        activeTabId: state.activeTabId === id ? (neighbour?.id ?? null) : state.activeTabId
      }
    })
  }
  const removeIfOpen = (id: string): boolean => {
    if (!get().tabs.some((tab) => tab.id === id)) return false
    remove(id)
    return true
  }
  return {
    tabs: [],
    pending: new Set(),
    activeTabId: null,
    missing: false,
    withNotes: null,
    gitHub: {},
    changeDiff: null,
    open: (kind, root, name, target) => {
      const { tabs, pending } = get()
      const key = target?.key ?? target?.id ?? null
      const existing = tabFor(tabs, kind, root, key)
      changeRequests += 1
      set({ changeDiff: null })
      if (existing) {
        // One still starting is chosen once hunk runs.
        if (!pending.has(existing.id)) set({ activeTabId: existing.id, missing: false })
        return
      }
      const tab: HunkTab = {
        id: crypto.randomUUID(),
        kind,
        root,
        target: target?.id ?? null,
        key,
        title: [KIND_LABEL[kind], name, ...(target ? [target.label] : [])].join(' · '),
        run: 0
      }
      set((state) => ({ tabs: [...state.tabs, tab], pending: new Set([...state.pending, tab.id]) }))
    },
    started: (id) => {
      requestedFiles.delete(id)
      set((state) =>
        state.pending.has(id)
          ? { pending: without(state.pending, id), activeTabId: id, missing: false }
          : state
      )
    },
    hunkMissing: (id) => {
      const requested = requestedFiles.get(id)
      const root = get().tabs.find((tab) => tab.id === id)?.root
      if (!removeIfOpen(id)) return
      set({ missing: true })
      // Opened for a file: its diff shows all the same.
      if (requested !== undefined && root !== undefined) showBuiltIn(root, requested, null)
    },
    startFailed: (id, error) => {
      if (removeIfOpen(id))
        notify({ severity: 'error', title: "Couldn't start hunk", body: mainErrorMessage(error) })
    },
    closeTab: remove,
    attachTerminal: (id, terminalId) => terminals.set(id, terminalId),
    requestClose: async (ids) => {
      const counts = await Promise.all(ids.map(notesIn))
      const kept = ids.filter((_id, index) => (counts[index] ?? 0) > 0)
      for (const id of ids) if (!kept.includes(id)) remove(id)
      if (kept.length === 0) return
      const [only] = kept
      const publish =
        kept.length === 1 &&
        get().tabs.some((tab) => tab.id === only && tab.kind === 'pull-request')
          ? (only ?? null)
          : null
      set({
        withNotes: { ids: kept, count: counts.reduce((sum, count) => sum + count, 0), publish }
      })
    },
    notesIn,
    loadGitHub: async (id) => {
      const terminalId = terminals.get(id)
      if (terminalId === undefined) return
      const put = (comments: TabGitHub['comments']) =>
        set((state) =>
          state.tabs.some((tab) => tab.id === id)
            ? {
                gitHub: {
                  ...state.gitHub,
                  [id]: { publishing: state.gitHub[id]?.publishing ?? false, comments }
                }
              }
            : state
        )
      put({ status: 'loading' })
      put(await window.desktop.loadPullRequestComments(terminalId).catch(failedCall))
    },
    publishToGitHub: async (id) => {
      const terminalId = terminals.get(id)
      const tab = get().tabs.find((each) => each.id === id)
      if (terminalId === undefined || tab === undefined) return false
      // One publish at a time: a second would post the same notes again.
      if (get().gitHub[id]?.publishing === true) return false
      const put = (gitHub: TabGitHub) =>
        set((state) =>
          state.tabs.some((each) => each.id === id)
            ? { gitHub: { ...state.gitHub, [id]: gitHub } }
            : state
        )
      const comments = get().gitHub[id]?.comments ?? { status: 'loading' }
      put({ comments, publishing: true })
      const result = await window.desktop
        .publishPullRequestNotes(terminalId)
        .catch((error: unknown): PullRequestPublish => ({
          status: 'failed',
          message: mainErrorMessage(error),
          posted: 0,
          comments: null
        }))
      put({
        comments: result.status === 'nothing' ? comments : (result.comments ?? comments),
        publishing: false
      })
      publishedNotice(tab.target ?? '', result)
      return result.status === 'published' && result.unplaced === 0
    },
    publishAndClose: async () => {
      const notes = get().withNotes
      set({ withNotes: null })
      if (notes === null || notes.publish === null) return
      if (await get().publishToGitHub(notes.publish)) for (const id of notes.ids) remove(id)
    },
    settleNotes: (close) => {
      const ids = get().withNotes?.ids ?? []
      set({ withNotes: null })
      if (close) for (const id of ids) remove(id)
    },
    reloadLog: (root) =>
      set((state) => {
        const tab = tabFor(state.tabs, 'log', root)
        // One still starting reads the history as it is now.
        if (tab === undefined || state.pending.has(tab.id)) return state
        return {
          tabs: state.tabs.map((each) => (each === tab ? { ...tab, run: tab.run + 1 } : each))
        }
      }),
    activateTab: (id) => set({ activeTabId: id }),
    dismissMissing: () => set({ missing: false }),
    showChange: (root, name, file) => {
      if (file.folder || file.nestedRepository) return
      const { tabs, pending, activeTabId, missing, changeDiff } = get()
      // hunk's review leaves untracked files out.
      if (missing || file.kind === 'untracked') {
        showBuiltIn(root, file, null)
        return
      }
      const tab = tabFor(tabs, 'review', root)
      if (tab !== undefined && pending.has(tab.id)) {
        // Shown once its hunk starts, if it hasn't read what to show yet.
        requestedFiles.set(tab.id, file)
        quietTabs.add(tab.id)
        changeRequests += 1
        set({ changeDiff: null })
        return
      }
      if (tab === undefined) {
        get().open('review', root, name)
        const opened = tabFor(get().tabs, 'review', root)
        if (opened === undefined) return
        requestedFiles.set(opened.id, file)
        quietTabs.add(opened.id)
        return
      }
      const request = ++changeRequests
      if (tab.id !== activeTabId || changeDiff !== null) quietTabs.add(tab.id)
      set({ activeTabId: tab.id, changeDiff: null })
      const terminalId = terminals.get(tab.id)
      if (terminalId === undefined) return
      navigations = navigations.then(async () => {
        // A file chosen since goes instead.
        if (request !== changeRequests) return
        const shown = await window.desktop
          .showFileInHunk(terminalId, file.path)
          .catch((error: unknown) => ({ status: 'none' as const, reason: mainErrorMessage(error) }))
        if (shown.status === 'none' && request === changeRequests)
          showBuiltIn(root, file, `hunk couldn’t show it: ${shown.reason}`)
      })
    },
    closeChangeDiff: () => {
      changeRequests += 1
      set({ changeDiff: null })
    },
    followStatus: (groups) => {
      const shown = get().changeDiff
      if (shown === null) return
      const group = groups.find((each) => each.root === shown.root)
      if (group?.status !== 'git') return
      const { path } = shown.file
      // An untracked folder's files are listed with it, one entry.
      const file =
        group.files.find((each) => each.path === path) ??
        (group.files.some((each) => each.folder && path.startsWith(`${each.path}/`))
          ? shown.file
          : undefined)
      if (file === undefined) get().closeChangeDiff()
      else showBuiltIn(shown.root, file, shown.note, true)
    }
  }
})
