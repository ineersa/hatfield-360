import type { AgentProvider } from '../../shared/agent-api'
import type { WorkerLaunch } from './worker-host'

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

/** The keystroke that interrupts the provider's current turn: Escape would quit AGY, Ctrl+C cancels its turn. */
export const interruptKey = (provider: AgentProvider): string =>
  provider === 'agy' ? '\x03' : '\x1b'
