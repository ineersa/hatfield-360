import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { useEditorTabStore } from '@/state/editor-tab-store'
import { followNotice, notify } from '@/state/notification-store'
import { useSettingsStore } from '@/state/settings-store'
import { useShellLayoutStore } from '@/state/shell-layout-store'
import type {
  LanguageServerOverview,
  LanguageServerSettingsView
} from '../../../shared/language-server-settings-api'

type LanguageServerSettingsState = {
  /** Every language server as Settings shows it; null until first asked. */
  servers: LanguageServerOverview[] | null
  /** What is wrong with the workspace file's `languageServers` block, one line each. */
  workspaceProblems: string[]
  error: string | null
  /** Follows language-servers.json and its problems; returns the unsubscribe. */
  connect: () => () => void
  /** Asks main for the servers again: whether each is installed, and what is set for it. */
  load: () => Promise<void>
  /** Opens language-servers.json in an editor tab, creating it with an explanation. */
  openFile: () => Promise<void>
}

const failed = (error: unknown): void => {
  notify({ severity: 'error', title: 'Language servers', body: mainErrorMessage(error) })
}

function showInEditor(path: string): void {
  useShellLayoutStore.getState().showFiles()
  useEditorTabStore.getState().open(path)
}

export const useLanguageServerSettingsStore = create<LanguageServerSettingsState>((set, get) => {
  // Problems in language-servers.json: the servers keep the options they could use, so they are warnings.
  const showNotice = followNotice((body) => ({
    severity: 'warning',
    title: 'Language servers',
    body,
    action: { label: 'Open language-servers.json', run: () => void get().openFile() }
  }))
  const apply = ({ notice }: LanguageServerSettingsView): void => {
    showNotice(notice)
    // Settings shows what is set; once it has asked, it follows every change.
    if (get().servers !== null) void get().load()
  }
  // Answers can come back out of order; only the latest asked is shown.
  let asked = 0
  return {
    servers: null,
    workspaceProblems: [],
    error: null,
    connect: () => {
      const unsubscribe = window.desktop.subscribeLanguageServerSettings(apply)
      const unsubscribeShow = window.desktop.subscribeShowLanguageServersFile(showInEditor)
      // A confirmed change of PHP server is shown with the chosen one's status.
      const unsubscribePhp = useSettingsStore.subscribe((state, previous) => {
        const key = 'languageServers.php.server'
        // Asked for already, maybe still on its way with the old server: asked again.
        if (state.values[key] !== previous.values[key] && asked > 0) void get().load()
      })
      window.desktop.getLanguageServerSettings().then(apply, failed)
      return () => {
        unsubscribe()
        unsubscribeShow()
        unsubscribePhp()
      }
    },
    load: async () => {
      const ask = ++asked
      try {
        const { servers, workspaceProblems } = await window.desktop.getLanguageServerOverview()
        if (ask === asked) set({ servers, workspaceProblems, error: null })
      } catch (error) {
        if (ask === asked) set({ error: mainErrorMessage(error) })
      }
    },
    openFile: () => window.desktop.openLanguageServersFile().then(showInEditor, failed)
  }
})
