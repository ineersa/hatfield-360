import { DEPENDABOT_CHANNELS } from '../../shared/dependabot-api'
import { readDependabot, refreshDependabot, snoozeDependabot } from '../github/dependabot-store'
import { whileFeatureOn } from '../settings/feature-switch'
import { handleTrusted } from './trusted-ipc'

/**
 * Refused while GitHub is off. An unexpected failure is reported in fixed words: its own message
 * could quote what was read.
 */
const fixedFailure =
  <T>(work: () => Promise<T>, message: string): (() => Promise<T>) =>
  () =>
    whileFeatureOn('github', () =>
      work().catch(() => {
        throw new Error(message)
      })
    )

export function registerDependabotIpc(): void {
  handleTrusted(
    DEPENDABOT_CHANNELS.read,
    fixedFailure(readDependabot, 'Dependabot alerts couldn’t be read.')
  )
  handleTrusted(
    DEPENDABOT_CHANNELS.refresh,
    fixedFailure(refreshDependabot, 'Dependabot alerts couldn’t be read.')
  )
  handleTrusted(DEPENDABOT_CHANNELS.snooze, (_event, request) =>
    fixedFailure(() => snoozeDependabot(request), 'The alerts couldn’t be snoozed.')()
  )
}
