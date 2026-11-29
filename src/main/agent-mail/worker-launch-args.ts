import type { AgentProvider } from '../../shared/agent-api'
import type { WorkerLaunch } from './worker-host'

/** The options a worker launch adds after the profile's own arguments, in the provider's syntax. */
export function workerLaunchArgs(
  provider: AgentProvider,
  {
    resume,
    model,
    reasoning,
    prompt
  }: Pick<WorkerLaunch, 'resume' | 'model' | 'reasoning' | 'prompt'>
): string[] {
  if (provider === 'hatfield')
    return [
      ...(resume === undefined ? [] : [`--resume=${resume}`]),
      ...(model === undefined ? [] : [`--model=${model}`]),
      ...(reasoning === undefined ? [] : [`--reasoning=${reasoning}`]),
      ...(prompt === undefined ? [] : [`--prompt=${prompt}`])
    ]
  return [
    ...(resume === undefined ? [] : ['--resume', resume]),
    ...(model === undefined ? [] : ['--model', model]),
    ...(reasoning === undefined ? [] : ['--effort', reasoning]),
    // Claude takes the prompt as a bare argument: a leading space keeps one starting with a dash from reading as an option.
    ...(prompt === undefined ? [] : [prompt.startsWith('-') ? ` ${prompt}` : prompt])
  ]
}
