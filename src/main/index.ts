import { workspaceStore } from './workspace/workspace-store'
import { registerLanguageServerIpc } from './ipc/language-server-ipc'
import { registerLanguageServerSettingsIpc } from './ipc/language-server-settings-ipc'
import { languageServerSessions } from './language-servers/language-server-sessions'
import { registerAgentIpc } from './ipc/agent-ipc'
import { registerChatAgentIpc } from './ipc/chat-agent-ipc'
import { endCommitMessageAgents, registerCommitMessageIpc } from './ipc/commit-message-ipc'
import { chatAgentHost } from './chat/chat-agent-host'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { agentMailServer } from './agent-mail/agent-mail-server'
import { peerNamesFile } from './agent-mail/peer-names-file'
import { workerPanes } from './agent-mail/worker-panes'
import { agentStatusServer } from './agent-status/status-server'
import { hunkOpenServer } from './terminal/hunk-terminal'
import { separateDevAppData } from './app-data-folder'
import { registerAppInfoIpc } from './ipc/app-info-ipc'
import { registerDiagnosticsIpc } from './ipc/diagnostics-ipc'
import { filesSessionStore } from './files/files-session-store'
import { registerEditorIpc } from './ipc/editor-ipc'
import { registerFilesSessionIpc } from './ipc/files-session-ipc'
import { registerFileTreeIpc } from './ipc/file-tree-ipc'
import { registerGitHubAttentionIpc } from './ipc/github-attention-ipc'
import { endAttentionBriefs, registerGitHubBriefIpc } from './ipc/github-brief-ipc'
import { registerRepositoryHealthIpc } from './ipc/repository-health-ipc'
import { registerDependabotIpc } from './ipc/dependabot-ipc'
import { registerReleaseHistoryIpc } from './ipc/release-history-ipc'
import { registerRepositoryActionsIpc } from './ipc/repository-actions-ipc'
import { registerKeybindingsIpc } from './ipc/keybindings-ipc'
import { registerMemorySearchIpc } from './ipc/memory-search-ipc'
import { registerMailboxIpc } from './ipc/mailbox-ipc'
import { registerSearchIpc } from './ipc/search-ipc'
import { registerSearchEverywhereIpc } from './ipc/search-everywhere-ipc'
import { registerSettingsIpc } from './ipc/settings-ipc'
import { registerShellLayoutIpc } from './ipc/shell-layout-ipc'
import { registerSourceControlIpc } from './ipc/source-control-ipc'
import { registerTaskBoardIpc } from './ipc/task-board-ipc'
import { registerGitHubLaunchIpc } from './ipc/github-launch-ipc'
import { registerTaskLinkIpc } from './ipc/task-link-ipc'
import { followFeatureSwitches } from './settings/feature-switch'
import { registerTaskHistoryIpc } from './ipc/task-history-ipc'
import { registerTerminalIpc } from './ipc/terminal-ipc'
import { registerWebLinkIpc } from './ipc/web-link-ipc'
import { registerWorkspaceIpc } from './ipc/workspace-ipc'
import { registerWorktreeIpc } from './ipc/worktree-ipc'
import { installAppMenu } from './menu/app-menu'
import { restoreShellPath } from './terminal/shell-lookup'
import { terminalSessions } from './terminal/terminal-sessions'
import { createMainWindow } from './window/main-window'
import { installPermissionPolicy } from './window/permission-policy'
import { quitWaitsForUnsavedChanges } from './window/unsaved-changes-guard'
import { windowStateStore } from './window/window-state-store'
import { chosenAppTheme, followAppTheme } from './window/window-theme'

// Before anything reads userData, and before ready so Chromium's profile follows.
separateDevAppData()
app.enableSandbox()

const shellPathReady = restoreShellPath(process.env, process.platform)
void Promise.all([app.whenReady(), shellPathReady]).then(async () => {
  if (quitting) return
  agentMailServer.useNames(peerNamesFile(() => join(app.getPath('userData'), 'peer-names.json')))
  agentMailServer.useWorkers(workerPanes())
  void agentStatusServer.start().catch((error: unknown) => {
    console.error('Starting agent status server failed:', error)
  })
  installPermissionPolicy()
  registerAppInfoIpc()
  registerDiagnosticsIpc()
  registerWorkspaceIpc()
  registerWorktreeIpc()
  followFeatureSwitches()
  registerTaskBoardIpc()
  registerTaskLinkIpc()
  registerGitHubLaunchIpc()
  registerTaskHistoryIpc()
  registerSourceControlIpc()
  registerCommitMessageIpc()
  registerFileTreeIpc()
  registerSearchIpc()
  registerSearchEverywhereIpc()
  registerEditorIpc()
  registerFilesSessionIpc()
  registerSettingsIpc()
  registerKeybindingsIpc()
  registerShellLayoutIpc()
  registerTerminalIpc()
  registerWebLinkIpc()
  registerGitHubAttentionIpc()
  registerGitHubBriefIpc()
  registerRepositoryHealthIpc()
  registerDependabotIpc()
  registerRepositoryActionsIpc()
  registerReleaseHistoryIpc()
  registerAgentIpc()
  registerMemorySearchIpc()
  registerMailboxIpc()
  registerChatAgentIpc()
  registerLanguageServerIpc()
  registerLanguageServerSettingsIpc()
  installAppMenu()
  followAppTheme()
  // The window opens where it was left and in the chosen theme, so both are read first.
  const [, theme] = await Promise.all([windowStateStore.load(), chosenAppTheme()])
  createMainWindow(theme)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void chosenAppTheme().then(createMainWindow)
    }
  })
})

// Quitting waits for the window state to be written and for every terminal's shell to end,
// so the last size and layout survive and no shell outlives the app.
let readyToQuit = false
let quitting = false
app.on('before-quit', (event) => {
  if (readyToQuit) return
  event.preventDefault()
  if (quitting) return
  // Unsaved edits are saved or discarded first; a cancelled quit leaves everything running.
  if (quitWaitsForUnsavedChanges()) return
  quitting = true
  const chatEnded = chatAgentHost.endAndWait()
  const commitMessagesEnded = endCommitMessageAgents()
  const briefsEnded = endAttentionBriefs()
  // Teardown changes live agent mappings; finish accepted checkpoints before ending processes.
  void workspaceStore
    .freezeTerminals()
    .then(() =>
      Promise.allSettled([
        agentStatusServer.stop().catch((error: unknown) => {
          console.error('Stopping agent status server failed:', error)
        }),
        agentMailServer.stop().catch((error: unknown) => {
          console.error('Stopping agent mail server failed:', error)
        }),
        hunkOpenServer.stop().catch((error: unknown) => {
          console.error('Stopping the hunk open socket failed:', error)
        }),
        windowStateStore
          .flush()
          .catch((error: unknown) => console.error('Saving window state failed:', error)),
        filesSessionStore
          .flush()
          .catch((error: unknown) => console.error('Saving Files sessions failed:', error)),
        workspaceStore
          .shutdown()
          .catch((error: unknown) => console.error('Closing workspace store failed:', error)),
        chatEnded,
        commitMessagesEnded,
        briefsEnded,
        terminalSessions.killAll(),
        languageServerSessions.stopAll()
      ])
    )
    .finally(() => {
      readyToQuit = true
      app.quit()
    })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
