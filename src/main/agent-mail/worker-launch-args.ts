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
