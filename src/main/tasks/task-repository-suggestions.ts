import { homedir } from 'node:os'
import type { TaskRepositorySuggestions } from '../../shared/task-board-api'
import { healthTargets } from '../github/attention-store'
import { safeRepository } from '../github/github-text'
import { discoverOwned } from '../github/incoming-sources'
import { featureBoundary } from '../settings/feature-context'

/**
 * The repositories GitHub Attention tracks for each account gh confirms signed in, as Add project
 * takes them. An account Attention hasn't listed its own repositories for yet has them listed once,
 * as Attention's discovery does, and kept nowhere.
 */
export async function suggestTaskRepositories(): Promise<TaskRepositorySuggestions> {
  const targets = await healthTargets()
  if (targets.status === 'no-gh')
    return { status: 'problem', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' }
  if (targets.status === 'signed-out')
    return { status: 'problem', message: 'gh isn’t signed in: run gh auth login.' }
  if (targets.status === 'failed') return { status: 'problem', message: targets.message }
  const { gh } = targets
  const accounts = await Promise.all(
    targets.accounts.map(async ({ account, repositories, discovered }) => {
      const found = discovered ? null : await discoverOwned(gh, homedir(), account)
      const owned =
        found === null || 'failed' in found
          ? []
          : found.owned
              .filter((each) => !each.archived && each.issuesEnabled)
              .map((each) => each.repository)
      const host = account.host === 'github.com' ? '' : `${account.host}/`
      const names = new Map(
        [...repositories, ...owned]
          .filter((name) => safeRepository(name))
          .map((name) => [name.toLowerCase(), `${host}${name}`])
      )
      return {
        host: account.host,
        login: account.login,
        repositories: [...names.values()],
        problem:
          found !== null && 'failed' in found ? 'Your own repositories couldn’t be listed.' : null
      }
    })
  )
  // Turned off meanwhile, Tasks shows nothing of it.
  featureBoundary()
  return { status: 'listed', accounts }
}
