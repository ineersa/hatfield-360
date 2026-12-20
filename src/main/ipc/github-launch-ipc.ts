import {
  type GitHubCheckout,
  GITHUB_LAUNCH_CHANNELS,
  type GitHubLaunchTarget
} from '../../shared/github-launch-api'
import { isPlainObject } from '../../shared/plain-object'
import { projectCheckouts } from '../git/project-checkouts'
import { remoteOnGitHub } from '../git/review'
import { launchPrompt, type LaunchSubject } from '../github/agent-launch-prompt'
import {
  forgetOfferedItem,
  launchableItem,
  offerItem,
  requestAccount
} from '../github/attention-store'
import { repositoryWithAlerts } from '../github/dependabot-store'
import { safeRepository } from '../github/github-text'
import { featureBoundary } from '../settings/feature-context'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import { handleTrusted } from './trusted-ipc'
import { workspaceCheckouts } from './workspace-checkouts'

/** The open workspace's checkouts with a remote naming the repository. */
const checkoutsOf = (
  host: string,
  repository: string
): Promise<{ generation: number; checkouts: GitHubCheckout[] }> =>
  workspaceCheckouts(async (projects) =>
    (await projectCheckouts(projects, (cwd) => remoteOnGitHub(cwd, host, repository))).map(
      ({ checkout, matched }) => ({ ...checkout, remote: matched })
    )
  )

/** What the launch is for, as main has it for the account gh confirms now; null when it hasn't. */
async function confirmedSubject(target: Record<string, unknown>): Promise<LaunchSubject | null> {
  const account = requestAccount(target)
  const source = target['source']
  if (account === null || !isPlainObject(source)) throw new Error('Invalid GitHub launch request.')
  const { host } = account
  if (typeof source['item'] === 'string') {
    const item = await launchableItem(account, source['item'])
    return item && { kind: item.kind, host, repository: item.repository, number: item.number }
  }
  if (!safeRepository(source['security'])) throw new Error('Invalid GitHub launch request.')
  const repository = await repositoryWithAlerts(account, source['security'])
  return repository === null ? null : { kind: 'security', host, repository }
}

/**
 * Where an agent launched for something the GitHub view shows starts, and its first prompt: both
 * checked and built here, from what main read. Call it while GitHub is on.
 */
export async function githubLaunch(
  target: Record<string, unknown>
): Promise<Pick<GitHubLaunchTarget, 'project' | 'cwd' | 'generation'> & { prompt: string }> {
  const subject = await confirmedSubject(target)
  featureBoundary()
  if (subject === null)
    throw new Error(
      'It is no longer listed for the signed-in GitHub account. Refresh the GitHub view and launch again.'
    )
  const { generation, checkouts } = await checkoutsOf(subject.host, subject.repository)
  if (target['generation'] !== generation) throw new Error('The workspace has changed.')
  const checkout = checkouts.find(
    (each) => each.project === target['project'] && each.cwd === target['cwd']
  )
  if (checkout === undefined)
    throw new Error('The folder is no longer a checkout of this repository in the workspace.')
  return {
    project: checkout.project,
    cwd: checkout.cwd,
    generation,
    prompt: launchPrompt(subject)
  }
}

export function registerGitHubLaunchIpc(): void {
  onFeatureOff('github', forgetOfferedItem)
  handleTrusted(GITHUB_LAUNCH_CHANNELS.checkouts, (_event, offer) =>
    whileFeatureOn('github', () => {
      const account = requestAccount(offer)
      if (
        !isPlainObject(offer) ||
        account === null ||
        !safeRepository(offer.repository) ||
        !isPlainObject(offer.source)
      )
        throw new Error('Invalid GitHub launch request.')
      if (typeof offer.source['item'] === 'string') offerItem(account, offer.source['item'])
      return checkoutsOf(account.host, offer.repository)
    })
  )
}
