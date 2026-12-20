import type { AgentApi } from './agent-api'
import type { BranchApi } from './branch-api'
import type { ChatAgentApi } from './chat-agent-api'
import type { CommitMessageApi } from './commit-message-api'
import type { DiagnosticsApi } from './diagnostics-api'
import type { EditorApi } from './editor-api'
import type { FilesSessionApi } from './files-session-api'
import type { FileTreeApi } from './file-tree-api'
import type { GitHubAttentionApi } from './github-attention-api'
import type { GitHubBriefApi } from './github-brief-api'
import type { KeybindingsApi } from './keybindings-api'
import type { LanguageServerApi } from './language-server-api'
import type { LanguageServerSettingsApi } from './language-server-settings-api'
import type { MailboxApi } from './mailbox-api'
import type { MemorySearchApi } from './memory-search-api'
import type { SearchApi } from './search-api'
import type { SearchEverywhereApi } from './search-everywhere-api'
import type { SettingsApi } from './settings-api'
import type { ShellLayoutApi } from './shell-layout-api'
import type { SourceControlApi } from './source-control-api'
import type { ReleaseHistoryApi } from './release-history-api'
import type { RepositoryActionsApi } from './repository-actions-api'
import type { RepositoryHealthApi } from './repository-health-api'
import type { DependabotApi } from './dependabot-api'
import type { ReviewApi } from './review-api'
import type { StashApi } from './stash-api'
import type { TaskBoardApi } from './task-board-api'
import type { GitHubLaunchApi } from './github-launch-api'
import type { TaskLinkApi } from './task-link-api'
import type { TaskHistoryApi } from './task-history-api'
import type { TerminalApi } from './terminal-api'
import type { WebLinkApi } from './web-link-api'
import type { WorkspaceApi } from './workspace-api'
import type { WorktreeApi } from './worktree-api'

export type AppInfo = {
  name: string
  version: string
  platform: string
  electronVersion: string
}

export const IPC_CHANNELS = {
  getAppInfo: 'app:get-info'
} as const

/** Everything the preload bridge exposes to the renderer as `window.desktop`. */
export type DesktopApi = WorkspaceApi &
  ChatAgentApi &
  AgentApi &
  MemorySearchApi &
  MailboxApi &
  SettingsApi &
  KeybindingsApi &
  ShellLayoutApi &
  TerminalApi &
  WebLinkApi &
  WorktreeApi &
  TaskBoardApi &
  TaskLinkApi &
  GitHubLaunchApi &
  TaskHistoryApi &
  SourceControlApi &
  BranchApi &
  StashApi &
  ReviewApi &
  GitHubAttentionApi &
  GitHubBriefApi &
  RepositoryHealthApi &
  RepositoryActionsApi &
  ReleaseHistoryApi &
  DependabotApi &
  CommitMessageApi &
  FileTreeApi &
  SearchApi &
  SearchEverywhereApi &
  EditorApi &
  FilesSessionApi &
  LanguageServerApi &
  LanguageServerSettingsApi &
  DiagnosticsApi & {
    getAppInfo: () => Promise<AppInfo>
  }
