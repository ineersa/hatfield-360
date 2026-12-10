import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AgentProfile, AgentProvider } from '../../shared/agent-api'

/** AGY keeps its conversations here, under the home folder the profile runs with. */
export const agyDataDir = (env: AgentProfile['env']): string =>
  join(env.HOME ?? homedir(), '.gemini', 'antigravity-cli')

/** The folder the launched program keeps its transcripts in: a transcript it reports must be inside it. */
export function providerDataDir(
  provider: AgentProvider,
  { env }: AgentProfile,
  cwd: string
): string | undefined {
  if (provider === 'claude')
    return resolve(
      cwd,
      env.CLAUDE_CONFIG_DIR ??
        process.env.CLAUDE_CONFIG_DIR ??
        join(env.HOME ?? homedir(), '.claude')
    )
  if (provider === 'agy') return resolve(cwd, agyDataDir(env))
  return undefined
}
