import { randomUUID } from 'node:crypto'
import type { AgentProvider, SandboxKey } from '../../shared/agent-api'
import type { GitHubAccount } from '../../shared/github-attention-api'
import type { GitHubLaunchSource } from '../../shared/github-launch-api'
import { featureRevisions } from '../settings/feature-context'
import type { LaunchSubject } from './agent-launch-prompt'
import { changedSince, trackingTicket } from './repository-tracking'

/** How long the window has to open the terminal of a launch it prepared. */
const WINDOW_LIMIT_MS = 30_000

/** One launch the user chose, as the item was listed when they did. */
type LaunchChoice = {
  account: GitHubAccount
  source: GitHubLaunchSource
  subject: LaunchSubject
  /** One of the account's own issues: launching leaves Created by me, which forgets its listing. */
  own: boolean
  provider: AgentProvider
  sandbox: SandboxKey | undefined
  generation: number
  project: string
  cwd: string
}

export type PreparedLaunch = LaunchChoice & {
  /** The window it was chosen in. */
  owner: object
  /** GitHub's feature revision and the account's tracking revision when it was chosen. */
  run: number
  tracking: number
}

const prepared = new Map<string, PreparedLaunch & { timer: ReturnType<typeof setTimeout> }>()

/** Keeps the chosen launch for its window to start once; returns what names it. */
export function prepareLaunch(owner: object, choice: LaunchChoice): string {
  const id = randomUUID()
  const timer = setTimeout(() => prepared.delete(id), WINDOW_LIMIT_MS)
  timer.unref()
  prepared.set(id, {
    ...choice,
    owner,
    run: featureRevisions.revision('github'),
    tracking: trackingTicket(choice.account),
    timer
  })
  return id
}

/** The launch the window prepared for that agent, once: whatever becomes of it, it can't start again. */
export function takeLaunch(
  owner: object,
  id: string,
  provider: AgentProvider
): PreparedLaunch | null {
  const launch = prepared.get(id)
  if (launch === undefined || launch.owner !== owner || launch.provider !== provider) return null
  prepared.delete(id)
  clearTimeout(launch.timer)
  return launch
}

/** Forgets every launch prepared for an account other than those gh confirms now. */
export function keepLaunchesOf(accounts: readonly GitHubAccount[]): void {
  for (const [id, { account, timer }] of prepared) {
    if (accounts.some(({ host, login }) => host === account.host && login === account.login))
      continue
    prepared.delete(id)
    clearTimeout(timer)
  }
}

/**
 * Whether nothing ended the launch since it was chosen: GitHub turned off, even if back on, or its
 * repository's tracking changed, even if restored.
 */
export const launchCurrent = ({ account, subject, run, tracking }: PreparedLaunch): boolean =>
  featureRevisions.revision('github') === run &&
  !changedSince(account, subject.repository, tracking)
