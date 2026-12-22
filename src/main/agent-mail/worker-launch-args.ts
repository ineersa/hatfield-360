import { basename } from 'node:path'
import type { AgentProfile, AgentProvider } from '../../shared/agent-api'
import type { WorkerLaunch, WorkerRequestedSettings } from './worker-host'

/**
 * What a worker launch adds in the provider's syntax: `options` after the profile's own arguments,
 * and `last` at the very end of the command.
 */
export function workerLaunchArgs(
  provider: AgentProvider,
  {
    resume,
    model,
    reasoning,
    prompt
  }: Pick<WorkerLaunch, 'resume' | 'model' | 'reasoning' | 'prompt'>
): { options: string[]; last: string[] } {
  if (provider === 'agy')
    return {
      last: [],
      // Joined to their option, so a value starting with a dash or a tilde stays the value, as typed.
      options: [
        ...(resume === undefined ? [] : [`--conversation=${resume}`]),
        ...(model === undefined ? [] : [`--model=${model}`]),
        ...(reasoning === undefined ? [] : [`--effort=${reasoning}`]),
        ...(prompt === undefined ? [] : [`--prompt-interactive=${prompt}`])
      ]
    }
  if (provider === 'hatfield')
    return {
      last: [],
      options: [
        ...(resume === undefined ? [] : [`--resume=${resume}`]),
        ...(model === undefined ? [] : [`--model=${model}`]),
        ...(reasoning === undefined ? [] : [`--reasoning=${reasoning}`]),
        ...(prompt === undefined ? [] : [`--prompt=${prompt}`])
      ]
    }
  return {
    options: [
      ...(resume === undefined ? [] : ['--resume', resume]),
      ...(model === undefined ? [] : ['--model', model]),
      ...(reasoning === undefined ? [] : ['--effort', reasoning])
    ],
    // Claude takes the prompt as a bare argument: after `--` no option before it, the profile's included, can take it as a value.
    // The leading space keeps a tilde from expanding to the home folder.
    last: prompt === undefined ? [] : ['--', prompt.startsWith('~') ? ` ${prompt}` : prompt]
  }
}

/**
 * The requested settings a resumed worker's conversation would lose: Claude its effort, AGY its model too.
 * Hatfield keeps both and would save passed ones as the user's defaults.
 */
export function settingsLostOnResume(
  provider: AgentProvider,
  requested: WorkerRequestedSettings | null | undefined
): Pick<WorkerLaunch, 'model' | 'reasoning'> {
  return {
    ...(provider === 'agy' && requested?.model ? { model: requested.model } : {}),
    ...(provider !== 'hatfield' && requested?.reasoning ? { reasoning: requested.reasoning } : {})
  }
}

/** The keystroke that interrupts the provider's current turn: Escape would quit AGY, Ctrl+C cancels its turn. */
export const interruptKey = (provider: AgentProvider): string =>
  provider === 'agy' ? '\x03' : '\x1b'

/**
 * Whether the profile already chooses a conversation, prompt or folder, which a launch that resumes
 * or prompts would repeat or contradict.
 */
export function overridesConversation(
  provider: AgentProvider,
  { executable, args }: Pick<AgentProfile, 'executable' | 'args'>
): boolean {
  const directClaudePrompt =
    provider === 'claude' &&
    basename(executable) === 'claude' &&
    !!args[0] &&
    !args[0].startsWith('-')
  return (
    directClaudePrompt ||
    args.some((arg) => {
      const option = arg.split('=')[0] ?? ''
      return (
        /^(?:--(?:resume|continue|conversation|fork-session|from-pr|session-id|prompt|prompt-interactive|print|cwd|storage)(?:=|$)|-[rcp]|--)$/u.test(
          option
        ) ||
        // AGY's -i is its initial prompt; for another provider it may be a wrapper's own option.
        (provider === 'agy' && option === '-i')
      )
    })
  )
}
