import { app } from 'electron'
import { spawn } from 'node:child_process'
import { buildNewWorkspaceLaunchSpec } from './new-workspace-launch'

/** Launches a separate Hatfield 360 app instance that opens a freshly generated workspace. */
export function launchNewWorkspaceInstance(): Promise<void> {
  const userDataDir = app.commandLine.hasSwitch('user-data-dir')
    ? app.commandLine.getSwitchValue('user-data-dir')
    : undefined
  const { command, args } = buildNewWorkspaceLaunchSpec({
    isPackaged: app.isPackaged,
    platform: process.platform,
    execPath: process.execPath,
    argv: process.argv,
    appPath: app.getAppPath(),
    env: process.env,
    ...(userDataDir ? { userDataDir } : {}),
    muteAudio: app.commandLine.hasSwitch('mute-audio')
  })
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      env: process.env
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
