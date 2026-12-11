export const NEW_WORKSPACE_SWITCH = 'new-workspace'
const NEW_WORKSPACE_FLAG = `--${NEW_WORKSPACE_SWITCH}`

export type NewWorkspaceLaunchInput = {
  isPackaged: boolean
  platform: NodeJS.Platform
  execPath: string
  argv: readonly string[]
  appPath: string
  env: NodeJS.ProcessEnv
  userDataDir?: string
  muteAudio?: boolean
}

export type NewWorkspaceLaunchSpec = {
  command: string
  args: string[]
}

/** Builds the executable and argument list for starting a separate Hatfield 360 instance with a new workspace. */
export function buildNewWorkspaceLaunchSpec(
  input: NewWorkspaceLaunchInput
): NewWorkspaceLaunchSpec {
  const command =
    input.isPackaged && input.platform === 'linux' && input.env.APPIMAGE
      ? input.env.APPIMAGE
      : input.execPath
  const args: string[] = []
  if (!input.isPackaged) {
    const entry = input.argv.slice(1).find((arg) => arg !== '' && !arg.startsWith('-'))
    args.push(entry ?? input.appPath)
  }
  if (input.userDataDir) args.push(`--user-data-dir=${input.userDataDir}`)
  if (input.muteAudio) args.push('--mute-audio')
  args.push(NEW_WORKSPACE_FLAG)
  return { command, args }
}
