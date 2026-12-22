import type { WebContents } from 'electron'
import {
  AGENT_PROVIDERS,
  isAgentProvider,
  type AgentProvider,
  type SandboxKey
} from '../../shared/agent-api'
import {
  type GitHubCheckout,
  GITHUB_LAUNCH_CHANNELS,
  type GitHubLaunchSource
} from '../../shared/github-launch-api'
import { isPlainObject } from '../../shared/plain-object'
import { agentEnabled } from '../../shared/settings-api'
import type { GitHubAccount } from '../../shared/github-attention-api'
import type { WorkspaceView } from '../../shared/workspace-api'
import { isRepositoryRoot } from '../git/git-repository'
import { projectCheckouts } from '../git/project-checkouts'
import { remotesOnGitHub } from '../git/review'
import { launchPrompt, type LaunchSubject } from '../github/agent-launch-prompt'
import {
  keepLaunchesOf,
  launchCurrent,
  type PreparedLaunch,
  prepareLaunch,
  takeLaunch
} from '../github/agent-launch-tickets'
import { listedForLaunch, requestAccount } from '../github/attention-store'
import { repositoryWithAlerts } from '../github/dependabot-store'
import { credentialFreeText, safeRepository } from '../github/github-text'
import { confirmedGh, knownHost } from '../github/pull-request-attention'
import { featureBoundary } from '../settings/feature-context'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import { settingsStore } from '../settings/settings-store'
import { LaunchRefused } from '../terminal/launch-refused'
import { workspaceStore } from '../workspace/workspace-store'
import { handleTrusted } from './trusted-ipc'
import { workspaceCheckouts } from './workspace-checkouts'

const INVALID = 'Invalid GitHub launch request.'
const NOT_LISTED =
  'It is no longer listed for the signed-in GitHub account. Refresh the GitHub view and launch again.'

/** The workspace as it last changed, for a check that can't wait; null until it does. */
let workspace: WorkspaceView | null = null

const credentialFree = (text: string): boolean => credentialFreeText(text) === text

/**
 * The remote that makes `cwd` a checkout of the repository, `origin` first; null when it isn't one.
 * Only a working tree's own top counts: a folder inside one would answer with its parent's remotes.
 */
async function checkoutRemote(
  cwd: string,
  host: string,
  repository: string
): Promise<string | null> {
  // A path or remote name shaped like a credential is never shown, and never shown as another.
  if (!credentialFree(cwd)) return null
  const remotes = (await remotesOnGitHub(cwd, host, repository)).filter(credentialFree)
  const remote = remotes.find((name) => name === 'origin') ?? remotes[0]
  return remote !== undefined && (await isRepositoryRoot(cwd)) ? remote : null
}

/** The open workspace's checkouts of the repository, or only the one at `only`. */
const checkoutsOf = (
  host: string,
  repository: string,
  only?: string
): Promise<{ generation: number; checkouts: GitHubCheckout[] }> =>
  workspaceCheckouts(async (projects) => {
    const found = await projectCheckouts(
      projects.filter(({ folder }) => credentialFree(folder)),
      async (cwd) =>
        only === undefined || cwd === only ? checkoutRemote(cwd, host, repository) : null
    )
    return found.map(({ checkout, matched }) => ({
      ...checkout,
      branch: checkout.branch !== null && credentialFree(checkout.branch) ? checkout.branch : null,
      remote: matched
    }))
  })

/** What the launch is for, as main has it listed now, and whether only as an own issue. */
function subjectNow(
  account: GitHubAccount,
  source: GitHubLaunchSource
): { subject: LaunchSubject; own: boolean } | null {
  const { host } = account
  if ('item' in source) {
    const listed = listedForLaunch(account, source.item)
    if (listed === null) return null
    const { kind, repository, number, own } = listed
    return { subject: { kind, host, repository, number }, own }
  }
  const repository = repositoryWithAlerts(account, source.security)
  return repository === null
    ? null
    : { subject: { kind: 'security', host, repository }, own: false }
}

/** Throws unless the agent is still on and its project still in the same open workspace; asks nothing. */
export function assertLaunchable({
  provider,
  generation,
  project
}: Pick<PreparedLaunch, 'provider' | 'generation' | 'project'>): void {
  // The profile was read before gh was asked: its agent may have been turned off since.
  if (!agentEnabled(settingsStore.valuesNow(), provider))
    throw new LaunchRefused(
      `${AGENT_PROVIDERS[provider]} is turned off in Settings, so nothing is started.`
    )
  if (
    workspace !== null &&
    (workspace.terminalGeneration !== generation ||
      !workspace.folders.some((folder) => !folder.missing && folder.path === project))
  )
    throw new LaunchRefused('The workspace has changed.')
}

/** Throws unless the launch may still start as it was chosen; asks nothing, so nothing can change meanwhile. */
function assertWanted(launch: PreparedLaunch): void {
  assertLaunchable(launch)
  const now = launch.own ? launch : subjectNow(launch.account, launch.source)
  if (
    !launchCurrent(launch) ||
    now === null ||
    launchPrompt(now.subject) !== launchPrompt(launch.subject)
  )
    throw new LaunchRefused(NOT_LISTED)
}

/** The launch the window prepared, taken so it can't start twice. */
export function takeGitHubLaunch(
  owner: WebContents,
  id: string,
  provider: AgentProvider
): PreparedLaunch {
  const launch = takeLaunch(owner, id, provider)
  if (launch === null)
    throw new Error(
      'This launch was already used or is no longer valid. Launch the agent again from the GitHub view.'
    )
  return launch
}

/**
 * Checks the launch as it stands now, around `ready`, which reads what else its terminal needs.
 * Hands back its prompt, and the check to repeat just before its program starts.
 */
export function checkedGitHubLaunch<T>(
  launch: PreparedLaunch,
  ready: () => Promise<T>
): Promise<{ ready: T; prompt: string; assertWanted: () => void }> {
  return whileFeatureOn('github', async () => {
    assertWanted(launch)
    const { host, repository } = launch.subject
    const { generation, checkouts } = await checkoutsOf(host, repository, launch.cwd)
    if (generation !== launch.generation) throw new Error('The workspace has changed.')
    if (!checkouts.some((each) => each.project === launch.project && each.cwd === launch.cwd))
      throw new Error('The folder is no longer a checkout of this repository in the workspace.')
    const needed = await ready()
    featureBoundary()
    // Last, as it takes longest: whoever is signed in now is who the launch is for.
    if ((await confirmedGh(launch.account)) === null) throw new Error(NOT_LISTED)
    if ((await workspaceStore.view()).terminalGeneration !== generation)
      throw new Error('The workspace has changed.')
    assertWanted(launch)
    return {
      ready: needed,
      prompt: launchPrompt(launch.subject),
      assertWanted: () => assertWanted(launch)
    }
  })
}

function requestedSource(value: unknown): GitHubLaunchSource {
  if (isPlainObject(value)) {
    const { item, security } = value
    if (typeof item === 'string' && security === undefined) return { item }
    if (safeRepository(security) && item === undefined) return { security }
  }
  throw new Error(INVALID)
}

function requestedSandbox(value: unknown): SandboxKey | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value) || typeof value.root !== 'string' || typeof value.name !== 'string')
    throw new Error(INVALID)
  return { root: value.root, name: value.name }
}

function prepare(owner: WebContents, request: unknown): string | null {
  const account = requestAccount(request)
  if (account === null || !isPlainObject(request)) throw new Error(INVALID)
  const { provider, generation, project, cwd } = request
  if (
    !isAgentProvider(provider) ||
    typeof generation !== 'number' ||
    typeof project !== 'string' ||
    typeof cwd !== 'string'
  )
    throw new Error(INVALID)
  const source = requestedSource(request.source)
  const sandbox = requestedSandbox(request.sandbox)
  const listed = subjectNow(account, source)
  return (
    listed &&
    prepareLaunch(owner, {
      account,
      source,
      ...listed,
      provider,
      sandbox,
      generation,
      project,
      cwd
    })
  )
}

export function registerGitHubLaunchIpc(): void {
  workspaceStore.onChange((view) => {
    workspace = view
  })
  onFeatureOff('github', () => keepLaunchesOf([]))
  handleTrusted(GITHUB_LAUNCH_CHANNELS.checkouts, (_event, host, repository) =>
    whileFeatureOn('github', async () => {
      if (typeof host !== 'string' || !knownHost(host) || !safeRepository(repository))
        throw new Error('Invalid GitHub repository.')
      return checkoutsOf(host, repository)
    })
  )
  handleTrusted(GITHUB_LAUNCH_CHANNELS.prepare, (event, request) =>
    whileFeatureOn('github', async () => prepare(event.sender, request))
  )
}
