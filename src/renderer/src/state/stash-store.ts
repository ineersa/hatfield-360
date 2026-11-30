import { create } from 'zustand'
import type { GitGroup } from '@/components/git/change-tree-rows'
import type { StashTarget } from '@/components/git/commit-plan'
import { mainErrorMessage } from '@/lib/main-error-message'
import { useHunkTabStore } from './hunk-tab-store'
import { useSourceControlStore } from './source-control-store'
import type { ChangedFile } from '../../../shared/source-control-api'
import type { StashEntry } from '../../../shared/stash-api'

/** What the Git panel shows: the changes to commit, or the stashes to bring back. */
export type GitPanelTab = 'commit' | 'stash'

/** The Stash or Drop dialog open over the Git panel. */
export type StashDialog =
  | { kind: 'stash'; target: StashTarget }
  | { kind: 'drop'; group: GitGroup; stash: StashEntry }

/** One working tree's stashes, newest first; null while first read. */
export type RepositoryStashes = { entries: StashEntry[] | null; problem: string | null }

/** The stash chosen in the Stash tab, by its working tree and commit; no `id` yet for a tree still read. */
type ChosenStash = { root: string; id: string }

/** The chosen stash's files; null while read. */
type StashFiles = { id: string; files: ChangedFile[] | null; problem: string | null }

type StashState = {
  tab: GitPanelTab
  showTab: (tab: GitPanelTab) => void
  /** Each git working tree's stashes, by root, as last read. */
  stashes: Record<string, RepositoryStashes>
  /** When they were last read, for their ages. */
  readAt: number
  chosen: ChosenStash | null
  files: StashFiles | null
  dialog: StashDialog | null
  /** Reads the stashes of these working trees again; a chosen stash that is gone moves the choice. */
  load: (groups: GitGroup[]) => Promise<void>
  /** Chooses a stash and reads its files. */
  choose: (root: string, id: string) => void
  /** The Stash tab with the working tree's newest stash chosen. */
  showStashesOf: (group: GitGroup) => void
  /** Asks for a message for stashing the target's files. */
  openStash: (target: StashTarget) => void
  /** Asks to confirm dropping a stash. */
  openDrop: (group: GitGroup, stash: StashEntry) => void
  close: () => void
  /** Stashes the Stash dialog's files with the message; they leave the changes, unchecked. */
  stash: (message: string) => Promise<void>
  /** Applies a stash to its working tree; `pop` drops it once applied. */
  unstash: (group: GitGroup, stash: StashEntry, pop: boolean) => Promise<void>
  /** Drops the stash being confirmed. */
  drop: () => Promise<void>
  /** Shows a stash in a hunk tab. */
  view: (group: GitGroup, stash: StashEntry) => void
}

const git = () => useSourceControlStore.getState()

/** A popped or dropped stash's tab could only fail to start again. */
function closeTabsOf(root: string, id: string): void {
  const hunk = useHunkTabStore.getState()
  for (const tab of hunk.tabs)
    if (tab.root === root && tab.kind === 'stash' && tab.target === id) hunk.closeTab(tab.id)
}

/** The choice while its stash is still there, else its working tree's newest stash, else the first found. */
function keptChoice(
  chosen: ChosenStash | null,
  roots: string[],
  stashes: Record<string, RepositoryStashes>
): ChosenStash | null {
  const newest = (root: string): ChosenStash | null => {
    const id = stashes[root]?.entries?.[0]?.id
    return id === undefined ? null : { root, id }
  }
  if (chosen !== null) {
    if (stashes[chosen.root]?.entries?.some((entry) => entry.id === chosen.id)) return chosen
    const sameTree = newest(chosen.root)
    if (sameTree !== null) return sameTree
  }
  for (const root of roots) {
    const next = newest(root)
    if (next !== null) return next
  }
  return null
}

export const useStashStore = create<StashState>((set, get) => {
  // Only the newest read of the stashes, and of the chosen stash's files, is kept.
  let loads = 0
  let fileReads = 0

  const readFiles = async ({ root, id }: ChosenStash): Promise<void> => {
    const read = ++fileReads
    set({ files: { id, files: null, problem: null } })
    let files: StashFiles
    try {
      files = { id, files: await window.desktop.listStashFiles(root, id), problem: null }
    } catch (error) {
      files = { id, files: [], problem: mainErrorMessage(error) }
    }
    if (read === fileReads) set({ files })
  }

  /** A stash's files never change: they are read again only for another stash, or after failing. */
  const setChoice = (chosen: ChosenStash | null): void => {
    set({ chosen })
    const { files } = get()
    if (chosen === null || chosen.id === '') {
      fileReads++
      set({ files: null })
    } else if (files?.id !== chosen.id || files.problem !== null) void readFiles(chosen)
  }

  return {
    tab: 'commit',
    showTab: (tab) => set({ tab }),
    stashes: {},
    readAt: 0,
    chosen: null,
    files: null,
    dialog: null,
    load: async (groups) => {
      const load = ++loads
      const roots = groups.map((group) => group.root)
      const read = await Promise.all(
        roots.map(async (root): Promise<[string, RepositoryStashes]> => {
          try {
            return [root, { entries: await window.desktop.listStashes(root), problem: null }]
          } catch (error) {
            return [root, { entries: [], problem: mainErrorMessage(error) }]
          }
        })
      )
      if (load !== loads) return
      const stashes = Object.fromEntries(read)
      set({ stashes, readAt: Date.now() })
      setChoice(keptChoice(get().chosen, roots, stashes))
    },
    choose: (root, id) => setChoice({ root, id }),
    showStashesOf: (group) => {
      set({ tab: 'stash' })
      // Not read yet: the next read chooses its newest.
      setChoice({ root: group.root, id: get().stashes[group.root]?.entries?.[0]?.id ?? '' })
    },
    openStash: (target) => set({ dialog: { kind: 'stash', target } }),
    openDrop: (group, stash) => set({ dialog: { kind: 'drop', group, stash } }),
    close: () => set({ dialog: null }),
    stash: async (message) => {
      const { dialog } = get()
      if (dialog?.kind !== 'stash') return
      const { group, files, untracked } = dialog.target
      set({ dialog: null })
      await git().runGitAction('stash', 'Stash', group, async () => {
        const outcome = await window.desktop.stashChanges({
          root: group.root,
          paths: files.map((file) => file.path),
          untracked: untracked.map((file) => file.path),
          message
        })
        if (outcome.ok) git().forgetChecks(group.root, [...files, ...untracked])
        return outcome
      })
    },
    unstash: async (group, stash, pop) => {
      await git().runGitAction('unstash', pop ? 'Pop' : 'Apply', group, async () => {
        const outcome = await window.desktop.unstash(group.root, stash.id, pop)
        if (outcome.ok && pop) closeTabsOf(group.root, stash.id)
        return outcome
      })
    },
    drop: async () => {
      const { dialog } = get()
      if (dialog?.kind !== 'drop') return
      const { group, stash } = dialog
      set({ dialog: null })
      await git().runGitAction('drop-stash', 'Drop', group, async () => {
        const outcome = await window.desktop.dropStash(group.root, stash.id)
        if (outcome.ok) closeTabsOf(group.root, stash.id)
        return outcome
      })
    },
    view: (group, stash) =>
      useHunkTabStore
        .getState()
        .open('stash', group.root, group.name, { id: stash.id, label: stash.message })
  }
})
