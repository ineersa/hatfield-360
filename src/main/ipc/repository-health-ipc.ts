import { REPOSITORY_HEALTH_CHANNELS } from '../../shared/repository-health-api'
import { readRepositoryHealth, refreshRepositoryHealth } from '../github/repository-health-store'
import { handleTrusted } from './trusted-ipc'

/** An unexpected failure is reported in fixed words: its own message could quote what was read. */
const fixedFailure =
  <T>(work: () => Promise<T>): (() => Promise<T>) =>
  () =>
    work().catch(() => {
      throw new Error('The repositories couldn’t be read.')
    })

export function registerRepositoryHealthIpc(): void {
  handleTrusted(REPOSITORY_HEALTH_CHANNELS.read, fixedFailure(readRepositoryHealth))
  handleTrusted(REPOSITORY_HEALTH_CHANNELS.refresh, fixedFailure(refreshRepositoryHealth))
}
