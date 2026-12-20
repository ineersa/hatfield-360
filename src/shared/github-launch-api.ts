import type { AgentCheckout } from './agent-checkout'
import type { GitHubAccount } from './github-attention-api'

/** What an agent is launched for: main tells which prompt applies from what it listed itself. */
export type GitHubLaunchSource =
  /** A pull request or issue by its Attention key, `host/owner/repo#number`. */
  | { item: string }
  /** `owner/repo`, for its open Dependabot alerts. */
  | { security: string }

/** Something the GitHub view shows that Launch agent was opened for. */
type GitHubLaunchOffer = {
  account: GitHubAccount
  /** `owner/repo` on the account's host. */
  repository: string
  source: GitHubLaunchSource
}

/** An agent launch for something the GitHub view shows; never a prompt or a link. */
export type GitHubLaunchTarget = {
  account: GitHubAccount
  source: GitHubLaunchSource
  /** The workspace the checkout was offered in. */
  generation: number
  project: string
  cwd: string
}

/** A checkout one of whose git remotes names the repository. */
export type GitHubCheckout = AgentCheckout & {
  /** That remote: `origin` when it is one, as a fork's own checkout may only name it `upstream`. */
  remote: string
}

type GitHubCheckouts = { generation: number; checkouts: GitHubCheckout[] }

export const GITHUB_LAUNCH_CHANNELS = { checkouts: 'github-launch:checkouts' } as const

export type GitHubLaunchApi = {
  /**
   * The workspace folders with a git remote naming the offer's repository, read locally; empty when
   * none does. Nothing is asked of GitHub. Main holds an own issue offered, as launching leaves
   * Created by me, which forgets it.
   */
  githubCheckouts: (offer: GitHubLaunchOffer) => Promise<GitHubCheckouts>
}
