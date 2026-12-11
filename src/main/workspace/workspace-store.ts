import { app } from 'electron'
import { NEW_WORKSPACE_SWITCH } from './new-workspace-launch'
import { WorkspaceStore } from './workspace-session'

export const workspaceStore = new WorkspaceStore(
  () => app.getPath('userData'),
  () => app.commandLine.hasSwitch(NEW_WORKSPACE_SWITCH)
)
