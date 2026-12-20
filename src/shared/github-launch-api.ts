import type { AgentCheckout } from './agent-checkout'
import type { AgentProvider, SandboxKey } from './agent-api'
import type { GitHubAccount } from './github-attention-api'

/** What an agent is launched for: main tells which prompt applies from what it listed itself. */
export type GitHubLaunchSource =
  /** A pull request or issue by its Attention key, `host/owner/repo#number`. */
  | { item: string }
  /** `owner/repo`, for its open Dependabot alerts. */
  | { security: string }

/** The launch the user chose for something the GitHub view shows; never a prompt or a link. */
type GitHubLaunchRequest = {
  account: GitHubAccount
  source: GitHubLaunchSource
  provider: AgentProvider
  sandbox?: SandboxKey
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

export const GITHUB_LAUNCH_CHANNELS = {
  checkouts: 'github-launch:checkouts',
  prepare: 'github-launch:prepare'
} as const

export type GitHubLaunchApi = {
  /**
   * The workspace's checkouts with a git remote naming `owner/repo` on the host, read locally; empty
   * when none has. Nothing is asked of GitHub.
   */
  githubCheckouts: (host: string, repository: string) => Promise<GitHubCheckouts>
  /**
   * Prepares the launch chosen while its item is still listed, for `launchAgent` to start once in
   * this window; null when the account's latest read doesn't list the item.
   */
  prepareGitHubLaunch: (request: GitHubLaunchRequest) => Promise<string | null>
}
