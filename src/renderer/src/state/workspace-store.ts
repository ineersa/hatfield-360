import { hydrateTerminals } from './terminal-workspace'
import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { followNotice, notify } from '@/state/notification-store'
import type {
  RecentTarget,
  WorkspaceFolderKind,
  WorkspaceView
} from '../../../shared/workspace-api'

type WorkspaceState = {
  workspace: WorkspaceView | null
  /** Loads the workspace and follows changes made in main (File menu, other windows); returns the unsubscribe. */
  connect: () => () => void
  apply: (workspace: WorkspaceView) => void
  addFolder: () => Promise<void>
  removeFolder: (path: string) => Promise<void>
  setFolderKind: (path: string, kind: WorkspaceFolderKind) => Promise<void>
  setFolderMultiRepo: (path: string, multiRepo: boolean) => Promise<void>
  setDirectoryExcluded: (path: string, excluded: boolean) => Promise<void>
  openWorkspaceFile: () => Promise<void>
  newWorkspace: () => Promise<void>
  openRecent: (target: RecentTarget) => Promise<void>
  removeRecent: (target: RecentTarget) => Promise<void>
  /** The status bar's Workspace Switcher menu is open. */
  switcherOpen: boolean
  setSwitcherOpen: (open: boolean) => void
}

const showNotice = followNotice((body) => ({ severity: 'error', title: 'Workspace', body }))

/** Runs a workspace action; a failure is shown as a notification. */
async function run(action: () => Promise<void>): Promise<void> {
  try {
    await action()
  } catch (error) {
    notify({ severity: 'error', title: 'Workspace', body: mainErrorMessage(error) })
  }
}

export const useWorkspaceStore = create<WorkspaceState>((set) => {
  const apply = (workspace: WorkspaceView): void => {
    hydrateTerminals(workspace)
    set({ workspace })
    showNotice(workspace.notice)
  }
  return {
    workspace: null,
    apply,
    connect: () => {
      const unsubscribe = window.desktop.subscribeWorkspace(apply)
      void run(async () => apply(await window.desktop.getWorkspace()))
      return unsubscribe
    },
    addFolder: () => run(() => window.desktop.addWorkspaceFolder()),
    removeFolder: (path) => run(() => window.desktop.removeWorkspaceFolder(path)),
    setFolderKind: (path, kind) => run(() => window.desktop.setWorkspaceFolderKind(path, kind)),
    setFolderMultiRepo: (path, multiRepo) =>
      run(() => window.desktop.setWorkspaceFolderMultiRepo(path, multiRepo)),
    setDirectoryExcluded: (path, excluded) =>
      run(() => window.desktop.setDirectoryExcluded(path, excluded)),
    openWorkspaceFile: () => run(() => window.desktop.openWorkspaceFile()),
    newWorkspace: () => run(() => window.desktop.newWorkspace()),
    openRecent: ({ kind, path }) => run(() => window.desktop.openRecent({ kind, path })),
    removeRecent: ({ kind, path }) => run(() => window.desktop.removeRecent({ kind, path })),
    switcherOpen: false,
    setSwitcherOpen: (switcherOpen) => set({ switcherOpen })
  }
})
