import { basename } from 'node:path'

export const NEW_WORKSPACE_SWITCH = 'new-workspace'
const NEW_WORKSPACE_FLAG = `--${NEW_WORKSPACE_SWITCH}`
const APPIMAGE_EXTRACT_AND_RUN_FLAG = '--appimage-extract-and-run'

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

function isAppImageExtractAndRun(input: NewWorkspaceLaunchInput): boolean {
  if (input.env.APPIMAGE_EXTRACT_AND_RUN === '1') return true
  if (input.env.APPDIR && basename(input.env.APPDIR).startsWith('appimage_extracted_')) {
    return true
  }
  return input.execPath.split('/').some((segment) => segment.startsWith('appimage_extracted_'))
}

/** Builds the executable and argument list for starting a separate Hatfield 360 instance with a new workspace. */
export function buildNewWorkspaceLaunchSpec(
  input: NewWorkspaceLaunchInput
): NewWorkspaceLaunchSpec {
  const isLinuxAppImage =
    input.isPackaged && input.platform === 'linux' && Boolean(input.env.APPIMAGE)
  const command = isLinuxAppImage && input.env.APPIMAGE ? input.env.APPIMAGE : input.execPath
  const args: string[] = []
  if (isLinuxAppImage && isAppImageExtractAndRun(input)) {
    args.push(APPIMAGE_EXTRACT_AND_RUN_FLAG)
  }
  if (!input.isPackaged) {
    const entry = input.argv.slice(1).find((arg) => arg !== '' && !arg.startsWith('-'))
    args.push(entry ?? input.appPath)
  }
  if (input.userDataDir) args.push(`--user-data-dir=${input.userDataDir}`)
  if (input.muteAudio) args.push('--mute-audio')
  args.push(NEW_WORKSPACE_FLAG)
  return { command, args }
}
