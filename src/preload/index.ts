import {
  AGENT_CHANNELS,
  type AgentNotification,
  type AgentSnapshot,
  type AgentWorkerRequest
} from '../shared/agent-api'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { CHAT_AGENT_CHANNELS, type ChatEvent } from '../shared/chat-agent-api'
import { type DesktopApi, IPC_CHANNELS } from '../shared/desktop-api'
import { EDITOR_CHANNELS } from '../shared/editor-api'
import { FILES_SESSION_CHANNELS } from '../shared/files-session-api'
import { FILE_TREE_CHANNELS } from '../shared/file-tree-api'
import { KEYBINDINGS_CHANNELS, type KeybindingsView } from '../shared/keybindings-api'
import {
  LANGUAGE_SERVER_SETTINGS_CHANNELS,
  type LanguageServerSettingsView
} from '../shared/language-server-settings-api'
import { SEARCH_CHANNELS, type SearchEvent } from '../shared/search-api'
import { SEARCH_EVERYWHERE_CHANNELS } from '../shared/search-everywhere-api'
import { SETTINGS_CHANNELS, type SettingsView } from '../shared/settings-api'
import { SHELL_LAYOUT_CHANNELS } from '../shared/shell-layout-api'
import { BRANCH_CHANNELS } from '../shared/branch-api'
import { STASH_CHANNELS } from '../shared/stash-api'
import { TASK_BOARD_CHANNELS } from '../shared/task-board-api'
import { TASK_LINK_CHANNELS } from '../shared/task-link-api'
import { RELEASE_HISTORY_CHANNELS } from '../shared/release-history-api'
import { REPOSITORY_ACTIONS_CHANNELS } from '../shared/repository-actions-api'
import { REPOSITORY_HEALTH_CHANNELS } from '../shared/repository-health-api'
import { DEPENDABOT_CHANNELS } from '../shared/dependabot-api'
import { REVIEW_CHANNELS } from '../shared/review-api'
import { GITHUB_ATTENTION_CHANNELS } from '../shared/github-attention-api'
import { GITHUB_LAUNCH_CHANNELS } from '../shared/github-launch-api'
import { GITHUB_BRIEF_CHANNELS } from '../shared/github-brief-api'
import { COMMIT_MESSAGE_CHANNELS } from '../shared/commit-message-api'
import { DIAGNOSTICS_CHANNELS } from '../shared/diagnostics-api'
import { SOURCE_CONTROL_CHANNELS, type HunkOpenTarget } from '../shared/source-control-api'
import { MEMORY_SEARCH_CHANNELS } from '../shared/memory-search-api'
import { MAILBOX_CHANNELS } from '../shared/mailbox-api'
import { LANGUAGE_SERVER_CHANNELS, type LanguageServerStatus } from '../shared/language-server-api'
import { TERMINAL_CHANNELS, type TerminalCommand, type TerminalExit } from '../shared/terminal-api'
import { type WorkspaceView, WORKSPACE_CHANNELS } from '../shared/workspace-api'
import { WEB_LINK_CHANNELS } from '../shared/web-link-api'
import { type ProjectWorktrees, WORKTREE_CHANNELS } from '../shared/worktree-api'
import { TASK_HISTORY_CHANNELS } from '../shared/task-history-api'

const desktopApi: DesktopApi = {
  reportSlowTask: (report) => ipcRenderer.invoke(DIAGNOSTICS_CHANNELS.reportSlowTask, report),
  startChat: (cwd) => ipcRenderer.invoke(CHAT_AGENT_CHANNELS.start, cwd),
  sendChatPrompt: (chatId, prompt) =>
    ipcRenderer.invoke(CHAT_AGENT_CHANNELS.prompt, chatId, prompt),
  answerChatPermission: (chatId, requestId, optionId) =>
    ipcRenderer.invoke(CHAT_AGENT_CHANNELS.answerPermission, chatId, requestId, optionId),
  setChatConfig: (chatId, configId, value) =>
    ipcRenderer.invoke(CHAT_AGENT_CHANNELS.setConfig, chatId, configId, value),
  stopChat: (chatId) => ipcRenderer.invoke(CHAT_AGENT_CHANNELS.stop, chatId),
  endChat: (chatId) => ipcRenderer.invoke(CHAT_AGENT_CHANNELS.end, chatId),
  generateWorkspaceMap: (chatId) => ipcRenderer.invoke(CHAT_AGENT_CHANNELS.generateMap, chatId),
  workspaceMapFile: () => ipcRenderer.invoke(CHAT_AGENT_CHANNELS.mapFile),
  resolveChatPaths: (chatId, paths) =>
    ipcRenderer.invoke(CHAT_AGENT_CHANNELS.resolvePaths, chatId, paths),
  chatAgentChoices: (provider, model) =>
    ipcRenderer.invoke(CHAT_AGENT_CHANNELS.choices, provider, model),
  subscribeChatEvents: (callback) => {
    const listener = (_event: unknown, chatEvent: ChatEvent): void => callback(chatEvent)
    ipcRenderer.on(CHAT_AGENT_CHANNELS.event, listener)
    return () => ipcRenderer.removeListener(CHAT_AGENT_CHANNELS.event, listener)
  },
  launchAgent: (request) => ipcRenderer.invoke(AGENT_CHANNELS.launch, request),
  getRecentConversations: (generation) => ipcRenderer.invoke(AGENT_CHANNELS.recent, generation),
  getAgentSessions: () => ipcRenderer.invoke(AGENT_CHANNELS.get),
  searchMemory: (request) => ipcRenderer.invoke(MEMORY_SEARCH_CHANNELS.search, request),
  recallMemory: (project, id) => ipcRenderer.invoke(MEMORY_SEARCH_CHANNELS.recall, project, id),
  readMailbox: (name) => ipcRenderer.invoke(MAILBOX_CHANNELS.read, name),
  subscribeMailboxChanges: (callback) => {
    const listener = (_event: unknown, name: string): void => callback(name)
    ipcRenderer.on(MAILBOX_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(MAILBOX_CHANNELS.changed, listener)
  },
  subscribeAgentNotifications: (callback) => {
    const listener = (_event: unknown, notice: AgentNotification): void => callback(notice)
    ipcRenderer.on(AGENT_CHANNELS.notification, listener)
    return () => ipcRenderer.removeListener(AGENT_CHANNELS.notification, listener)
  },
  subscribeWorkerRequests: (callback) => {
    const listener = (_event: unknown, request: AgentWorkerRequest): void => callback(request)
    ipcRenderer.on(AGENT_CHANNELS.worker, listener)
    return () => ipcRenderer.removeListener(AGENT_CHANNELS.worker, listener)
  },
  answerWorkerClose: (ticket, closed) =>
    ipcRenderer.invoke(AGENT_CHANNELS.workerClose, ticket, closed),
  subscribeAgentSessions: (callback) => {
    const listener = (_event: unknown, snapshot: AgentSnapshot): void => callback(snapshot)
    ipcRenderer.on(AGENT_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(AGENT_CHANNELS.changed, listener)
  },
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getAppInfo),
  checkpointTerminals: (generation, layout) =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.checkpointTerminals, generation, layout),
  getWorkspace: () => ipcRenderer.invoke(WORKSPACE_CHANNELS.get),
  addWorkspaceFolder: () => ipcRenderer.invoke(WORKSPACE_CHANNELS.addFolder),
  removeWorkspaceFolder: (path) => ipcRenderer.invoke(WORKSPACE_CHANNELS.removeFolder, path),
  setWorkspaceFolderKind: (path, kind) =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.setFolderKind, path, kind),
  setWorkspaceFolderMultiRepo: (path, multiRepo) =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.setFolderMultiRepo, path, multiRepo),
  setDirectoryExcluded: (path, excluded) =>
    ipcRenderer.invoke(WORKSPACE_CHANNELS.setDirectoryExcluded, path, excluded),
  openWorkspaceFile: () => ipcRenderer.invoke(WORKSPACE_CHANNELS.openFile),
  newWorkspace: () => ipcRenderer.invoke(WORKSPACE_CHANNELS.newWorkspace),
  openRecent: (target) => ipcRenderer.invoke(WORKSPACE_CHANNELS.openRecent, target),
  removeRecent: (target) => ipcRenderer.invoke(WORKSPACE_CHANNELS.removeRecent, target),
  subscribeWorkspace: (callback) => {
    const listener = (_event: unknown, workspace: WorkspaceView): void => callback(workspace)
    ipcRenderer.on(WORKSPACE_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(WORKSPACE_CHANNELS.changed, listener)
  },
  pruneMissingWorktrees: (project, path) =>
    ipcRenderer.invoke(WORKTREE_CHANNELS.pruneMissing, project, path),
  getWorktrees: () => ipcRenderer.invoke(WORKTREE_CHANNELS.get),
  subscribeWorktrees: (callback) => {
    const listener = (_event: unknown, projects: ProjectWorktrees[]): void => callback(projects)
    ipcRenderer.on(WORKTREE_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(WORKTREE_CHANNELS.changed, listener)
  },
  getSourceControlStatus: () => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.status),
  commitChanges: (request) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.commit, request),
  getLastCommitMessage: (root) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.lastCommitMessage, root),
  pushBranch: (root) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.push, root),
  pullBranch: (root) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.pull, root),
  rollbackChanges: (root, paths) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.rollback, root, paths),
  fetchRemote: (root) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.fetch, root),
  listUntrackedFolder: (root, path) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.listUntrackedFolder, root, path),
  addUntrackedFiles: (root, paths) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.addUntracked, root, paths),
  ignoreUntrackedFile: (root, path) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.ignoreUntracked, root, path),
  launchHunk: (request) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.launchHunk, request),
  hunkNoteCount: (terminalId) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.hunkNoteCount, terminalId),
  loadPullRequestComments: (terminalId) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.loadPullRequestComments, terminalId),
  publishPullRequestNotes: (terminalId) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.publishPullRequestNotes, terminalId),
  hunkSession: (terminalId) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.hunkSession, terminalId),
  answerHunkQuestions: (terminalId) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.answerHunkQuestions, terminalId),
  showInHunk: (path, line, terminalIds) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.showInHunk, path, line, terminalIds),
  openHunkSelection: (terminalId) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.openHunkSelection, terminalId),
  hunkNotesInFile: (path, terminalIds) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.hunkNotesInFile, path, terminalIds),
  addHunkNote: (path, lines, text, terminalIds) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.addHunkNote, path, lines, text, terminalIds),
  showFileInHunk: (terminalId, path) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.showFileInHunk, terminalId, path),
  getChangeDiff: (root, path) => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.changeDiff, root, path),
  abortGitOperation: (root, operation) =>
    ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.abortOperation, root, operation),
  cancelSourceControlAction: () => ipcRenderer.invoke(SOURCE_CONTROL_CHANNELS.cancel),
  generateCommitMessage: (request) => ipcRenderer.invoke(COMMIT_MESSAGE_CHANNELS.generate, request),
  cancelCommitMessage: () => ipcRenderer.invoke(COMMIT_MESSAGE_CHANNELS.cancel),
  hatfieldCommitMessageOptions: (model) =>
    ipcRenderer.invoke(COMMIT_MESSAGE_CHANNELS.hatfieldOptions, model),
  listStashes: (root) => ipcRenderer.invoke(STASH_CHANNELS.list, root),
  listStashFiles: (root, id) => ipcRenderer.invoke(STASH_CHANNELS.files, root, id),
  stashChanges: (request) => ipcRenderer.invoke(STASH_CHANNELS.push, request),
  unstash: (root, id, pop) => ipcRenderer.invoke(STASH_CHANNELS.apply, root, id, pop),
  dropStash: (root, id) => ipcRenderer.invoke(STASH_CHANNELS.drop, root, id),
  repositoryReview: (root) => ipcRenderer.invoke(REVIEW_CHANNELS.repository, root),
  listPullRequests: (root) => ipcRenderer.invoke(REVIEW_CHANNELS.pullRequests, root),
  readRepositoryHealth: () => ipcRenderer.invoke(REPOSITORY_HEALTH_CHANNELS.read),
  refreshRepositoryHealth: () => ipcRenderer.invoke(REPOSITORY_HEALTH_CHANNELS.refresh),
  openActionsRuns: (target, request) =>
    ipcRenderer.invoke(REPOSITORY_ACTIONS_CHANNELS.open, target, request),
  moreActionsRuns: (listing) => ipcRenderer.invoke(REPOSITORY_ACTIONS_CHANNELS.more, listing),
  readActionsJobs: (listing, run, attempt) =>
    ipcRenderer.invoke(REPOSITORY_ACTIONS_CHANNELS.jobs, listing, run, attempt),
  closeActionsRuns: (request) => ipcRenderer.invoke(REPOSITORY_ACTIONS_CHANNELS.close, request),
  openReleaseHistory: (target, request) =>
    ipcRenderer.invoke(RELEASE_HISTORY_CHANNELS.open, target, request),
  moreReleaseHistory: (listing) => ipcRenderer.invoke(RELEASE_HISTORY_CHANNELS.more, listing),
  readReleaseNotes: (listing, release) =>
    ipcRenderer.invoke(RELEASE_HISTORY_CHANNELS.notes, listing, release),
  closeReleaseHistory: (request) => ipcRenderer.invoke(RELEASE_HISTORY_CHANNELS.close, request),
  readDependabot: () => ipcRenderer.invoke(DEPENDABOT_CHANNELS.read),
  refreshDependabot: () => ipcRenderer.invoke(DEPENDABOT_CHANNELS.refresh),
  snoozeDependabot: (request) => ipcRenderer.invoke(DEPENDABOT_CHANNELS.snooze, request),
  readAttention: () => ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.read),
  refreshAttention: () => ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.refresh),
  triageAttention: (request) => ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.triage, request),
  changeTracking: (request) => ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.tracking, request),
  readIssueDetails: (request) =>
    ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.issueDetails, request),
  readAuthoredIssues: (request) =>
    ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.authoredIssues, request),
  forgetAuthoredIssues: () => ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.forgetAuthored),
  changeVisibility: (request) => ipcRenderer.invoke(GITHUB_ATTENTION_CHANNELS.visibility, request),
  previewAttentionBrief: (request) => ipcRenderer.invoke(GITHUB_BRIEF_CHANNELS.preview, request),
  runAttentionBrief: (previewId) => ipcRenderer.invoke(GITHUB_BRIEF_CHANNELS.run, previewId),
  cancelAttentionBrief: () => ipcRenderer.invoke(GITHUB_BRIEF_CHANNELS.cancel),
  listBranches: (root) => ipcRenderer.invoke(BRANCH_CHANNELS.list, root),
  previewSwitch: (root, branch) => ipcRenderer.invoke(BRANCH_CHANNELS.preview, root, branch),
  switchBranch: (root, branch) => ipcRenderer.invoke(BRANCH_CHANNELS.switch, root, branch),
  createBranch: (request) => ipcRenderer.invoke(BRANCH_CHANNELS.create, request),
  deleteBranch: (root, name, force) =>
    ipcRenderer.invoke(BRANCH_CHANNELS.delete, root, name, force),
  listDirectory: (path) => ipcRenderer.invoke(FILE_TREE_CHANNELS.list, path),
  watchDirectories: (paths) => ipcRenderer.invoke(FILE_TREE_CHANNELS.watch, paths),
  copyPath: (path, form, lines) =>
    ipcRenderer.invoke(FILE_TREE_CHANNELS.copyPath, path, form, lines),
  revealPath: (path) => ipcRenderer.invoke(FILE_TREE_CHANNELS.reveal, path),
  trashPaths: (paths) => ipcRenderer.invoke(FILE_TREE_CHANNELS.trash, paths),
  renamePath: (path, name) => ipcRenderer.invoke(FILE_TREE_CHANNELS.rename, path, name),
  movePath: (path, target) => ipcRenderer.invoke(FILE_TREE_CHANNELS.move, path, target),
  movePathsInto: (paths, folder) => ipcRenderer.invoke(FILE_TREE_CHANNELS.moveInto, paths, folder),
  copyPathsInto: (paths, folder) => ipcRenderer.invoke(FILE_TREE_CHANNELS.copyInto, paths, folder),
  // Only a file the user dropped or picked has a path; the page can't name one of its own.
  copyDroppedFiles: (files, folder) =>
    ipcRenderer.invoke(
      FILE_TREE_CHANNELS.copyIn,
      files.map((file) => webUtils.getPathForFile(file)).filter((path) => path !== ''),
      folder
    ),
  createEntry: (folder, name, kind) =>
    ipcRenderer.invoke(FILE_TREE_CHANNELS.create, folder, name, kind),
  subscribeDirectoryChanges: (callback) => {
    const listener = (_event: unknown, paths: string[]): void => callback(paths)
    ipcRenderer.on(FILE_TREE_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(FILE_TREE_CHANNELS.changed, listener)
  },
  startSearch: (id, query) => ipcRenderer.invoke(SEARCH_CHANNELS.start, id, query),
  cancelSearch: () => ipcRenderer.invoke(SEARCH_CHANNELS.cancel),
  replaceInFiles: (request) => ipcRenderer.invoke(SEARCH_CHANNELS.replace, request),
  findWorkspaceFiles: (query) => ipcRenderer.invoke(SEARCH_EVERYWHERE_CHANNELS.findFiles, query),
  findUnlistedPaths: (paths) => ipcRenderer.invoke(SEARCH_EVERYWHERE_CHANNELS.findUnlisted, paths),
  subscribeSearch: (callback) => {
    const listener = (_event: unknown, event: SearchEvent): void => callback(event)
    ipcRenderer.on(SEARCH_CHANNELS.event, listener)
    return () => ipcRenderer.removeListener(SEARCH_CHANNELS.event, listener)
  },
  readTextFile: (path) => ipcRenderer.invoke(EDITOR_CHANNELS.read, path),
  readImage: (path) => ipcRenderer.invoke(EDITOR_CHANNELS.readImage, path),
  readBaseText: (path, base) => ipcRenderer.invoke(EDITOR_CHANNELS.baseText, path, base),
  blameText: (path, contents) => ipcRenderer.invoke(EDITOR_CHANNELS.blame, path, contents),
  writeTextFile: (path, contents, base) =>
    ipcRenderer.invoke(EDITOR_CHANNELS.write, path, contents, base),
  releaseTextFile: (path) => ipcRenderer.invoke(EDITOR_CHANNELS.release, path),
  subscribeFileChanges: (callback) => {
    const listener = (_event: unknown, paths: string[]): void => callback(paths)
    ipcRenderer.on(EDITOR_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(EDITOR_CHANNELS.changed, listener)
  },
  subscribeSaveCommand: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on(EDITOR_CHANNELS.save, listener)
    return () => ipcRenderer.removeListener(EDITOR_CHANNELS.save, listener)
  },
  setUnsavedChanges: (unsaved) => ipcRenderer.invoke(EDITOR_CHANNELS.setUnsaved, unsaved),
  subscribeCloseRequest: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on(EDITOR_CHANNELS.closeRequested, listener)
    return () => ipcRenderer.removeListener(EDITOR_CHANNELS.closeRequested, listener)
  },
  answerCloseRequest: (proceed) => ipcRenderer.invoke(EDITOR_CHANNELS.answerClose, proceed),
  getFilesSession: (workspace) => ipcRenderer.invoke(FILES_SESSION_CHANNELS.get, workspace),
  saveFilesSession: (workspace, session) =>
    ipcRenderer.invoke(FILES_SESSION_CHANNELS.save, workspace, session),
  getSettings: () => ipcRenderer.invoke(SETTINGS_CHANNELS.get),
  updateSetting: (key, value) => ipcRenderer.invoke(SETTINGS_CHANNELS.update, key, value),
  openSettingsFile: () => ipcRenderer.invoke(SETTINGS_CHANNELS.openFile),
  subscribeSettings: (callback) => {
    const listener = (_event: unknown, settings: SettingsView): void => callback(settings)
    ipcRenderer.on(SETTINGS_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(SETTINGS_CHANNELS.changed, listener)
  },
  getKeybindings: () => ipcRenderer.invoke(KEYBINDINGS_CHANNELS.get),
  openKeybindingsFile: () => ipcRenderer.invoke(KEYBINDINGS_CHANNELS.openFile),
  subscribeKeybindings: (callback) => {
    const listener = (_event: unknown, view: KeybindingsView): void => callback(view)
    ipcRenderer.on(KEYBINDINGS_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(KEYBINDINGS_CHANNELS.changed, listener)
  },
  subscribeShowKeybindingsFile: (callback) => {
    const listener = (_event: unknown, path: string): void => callback(path)
    ipcRenderer.on(KEYBINDINGS_CHANNELS.showFile, listener)
    return () => ipcRenderer.removeListener(KEYBINDINGS_CHANNELS.showFile, listener)
  },
  getLanguageServerSettings: () => ipcRenderer.invoke(LANGUAGE_SERVER_SETTINGS_CHANNELS.get),
  getLanguageServerOverview: () => ipcRenderer.invoke(LANGUAGE_SERVER_SETTINGS_CHANNELS.overview),
  openLanguageServersFile: () => ipcRenderer.invoke(LANGUAGE_SERVER_SETTINGS_CHANNELS.openFile),
  subscribeLanguageServerSettings: (callback) => {
    const listener = (_event: unknown, view: LanguageServerSettingsView): void => callback(view)
    ipcRenderer.on(LANGUAGE_SERVER_SETTINGS_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(LANGUAGE_SERVER_SETTINGS_CHANNELS.changed, listener)
  },
  subscribeShowLanguageServersFile: (callback) => {
    const listener = (_event: unknown, path: string): void => callback(path)
    ipcRenderer.on(LANGUAGE_SERVER_SETTINGS_CHANNELS.showFile, listener)
    return () => ipcRenderer.removeListener(LANGUAGE_SERVER_SETTINGS_CHANNELS.showFile, listener)
  },
  getShellLayout: () => ipcRenderer.invoke(SHELL_LAYOUT_CHANNELS.get),
  saveShellLayout: (layout) => ipcRenderer.invoke(SHELL_LAYOUT_CHANNELS.save, layout),
  readTaskBoard: (request) => ipcRenderer.invoke(TASK_BOARD_CHANNELS.read, request),
  suggestTaskRepositories: () => ipcRenderer.invoke(TASK_BOARD_CHANNELS.suggestRepositories),
  checkTaskProject: (request) => ipcRenderer.invoke(TASK_BOARD_CHANNELS.checkProject, request),
  addTaskProject: (request) => ipcRenderer.invoke(TASK_BOARD_CHANNELS.addProject, request),
  removeTaskProject: (request) => ipcRenderer.invoke(TASK_BOARD_CHANNELS.removeProject, request),
  restoreTaskProject: (request) => ipcRenderer.invoke(TASK_BOARD_CHANNELS.restoreProject, request),
  readTaskDetails: (request) => ipcRenderer.invoke(TASK_BOARD_CHANNELS.details, request),
  readTaskHistory: (request) => ipcRenderer.invoke(TASK_HISTORY_CHANNELS.read, request),
  cancelTaskHistory: (session) => ipcRenderer.invoke(TASK_HISTORY_CHANNELS.cancel, session),
  closeTaskHistory: () => ipcRenderer.invoke(TASK_HISTORY_CHANNELS.close),
  readHistoryDetails: (request) => ipcRenderer.invoke(TASK_HISTORY_CHANNELS.details, request),
  githubCheckouts: (host, repository) =>
    ipcRenderer.invoke(GITHUB_LAUNCH_CHANNELS.checkouts, host, repository),
  prepareGitHubLaunch: (request) => ipcRenderer.invoke(GITHUB_LAUNCH_CHANNELS.prepare, request),
  taskDestinations: (repository) => ipcRenderer.invoke(TASK_LINK_CHANNELS.destinations, repository),
  spawnTerminal: (request) => ipcRenderer.invoke(TERMINAL_CHANNELS.spawn, request),
  writeTerminal: (id, data) => ipcRenderer.invoke(TERMINAL_CHANNELS.write, id, data),
  resizeTerminal: (id, cols, rows) => ipcRenderer.invoke(TERMINAL_CHANNELS.resize, id, cols, rows),
  killTerminal: (id) => ipcRenderer.invoke(TERMINAL_CHANNELS.kill, id),
  ackTerminalOutput: (id, bytes) => ipcRenderer.invoke(TERMINAL_CHANNELS.ack, id, bytes),
  openWebLink: (url) => ipcRenderer.invoke(WEB_LINK_CHANNELS.open, url),
  connectLanguageServer: (path, languageId) =>
    ipcRenderer.invoke(LANGUAGE_SERVER_CHANNELS.connect, path, languageId),
  sendLanguageServerMessage: (id, message) =>
    ipcRenderer.invoke(LANGUAGE_SERVER_CHANNELS.send, id, message),
  disconnectLanguageServer: (id) => ipcRenderer.invoke(LANGUAGE_SERVER_CHANNELS.disconnect, id),
  subscribeLanguageServerMessages: (callback) => {
    const listener = (_event: unknown, id: string, message: unknown): void => callback(id, message)
    ipcRenderer.on(LANGUAGE_SERVER_CHANNELS.message, listener)
    return () => ipcRenderer.removeListener(LANGUAGE_SERVER_CHANNELS.message, listener)
  },
  subscribeLanguageServerStatus: (callback) => {
    const listener = (_event: unknown, status: LanguageServerStatus): void => callback(status)
    ipcRenderer.on(LANGUAGE_SERVER_CHANNELS.status, listener)
    return () => ipcRenderer.removeListener(LANGUAGE_SERVER_CHANNELS.status, listener)
  },
  readTerminalClipboard: () => ipcRenderer.invoke(TERMINAL_CHANNELS.readClipboard),
  writeTerminalClipboard: (text) => ipcRenderer.invoke(TERMINAL_CHANNELS.writeClipboard, text),
  subscribeTerminalData: (callback) => {
    const listener = (_event: unknown, id: string, data: string): void => callback(id, data)
    ipcRenderer.on(TERMINAL_CHANNELS.data, listener)
    return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.data, listener)
  },
  subscribeTerminalExit: (callback) => {
    const listener = (_event: unknown, exit: TerminalExit): void => callback(exit)
    ipcRenderer.on(TERMINAL_CHANNELS.exit, listener)
    return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.exit, listener)
  },
  subscribeTerminalCommand: (callback) => {
    const listener = (_event: unknown, command: TerminalCommand): void => callback(command)
    ipcRenderer.on(TERMINAL_CHANNELS.command, listener)
    return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.command, listener)
  },
  subscribeHunkOpen: (callback) => {
    const listener = (_event: unknown, target: HunkOpenTarget): void => callback(target)
    ipcRenderer.on(SOURCE_CONTROL_CHANNELS.openFromHunk, listener)
    return () => ipcRenderer.removeListener(SOURCE_CONTROL_CHANNELS.openFromHunk, listener)
  },
  subscribeShowSettings: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on(SETTINGS_CHANNELS.showPage, listener)
    return () => ipcRenderer.removeListener(SETTINGS_CHANNELS.showPage, listener)
  }
}

contextBridge.exposeInMainWorld('desktop', desktopApi)
