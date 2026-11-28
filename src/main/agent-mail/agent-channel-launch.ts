import { join } from 'node:path'
import { unpackedPath } from '../asar-unpacked-path'

/** The option Claude Code preselects on its development-channel warning; the app answers it for launches it flagged. */
export const CHANNEL_WARNING_OPTION = 'I am using this for local development'

/**
 * Arguments appended after a Claude profile's own, so the session starts the `h360` channel. The channel
 * runs on the app's own Electron as Node, so it needs no Node on PATH, and inherits the launch credentials.
 */
export function claudeChannelArgs(
  executable = process.execPath,
  script = unpackedPath(join(__dirname, 'agent-channel.js'))
): string[] {
  const config = {
    mcpServers: {
      h360: { command: executable, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } }
    }
  }
  return [
    '--mcp-config',
    JSON.stringify(config),
    '--dangerously-load-development-channels',
    'server:h360'
  ]
}
