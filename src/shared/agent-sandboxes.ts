import {
  isAgentProvider,
  type AgentProfile,
  type AgentProvider,
  type SandboxKey
} from './agent-api'
import { checkAgentProfile } from './agent-profile'
import { isPlainObject } from './plain-object'
import { innerRepositoryOf } from './project-repositories'
import type { ProjectWorktrees } from './worktree-api'

export type AgentSandbox = SandboxKey & AgentProfile & { provider: AgentProvider }

export function checkSandboxes(raw: unknown): { value: AgentSandbox[] } | { problem: string } {
  if (!Array.isArray(raw) || raw.length > 256) return { problem: 'must list at most 256 sandboxes' }
  const value: AgentSandbox[] = []
  for (const entry of raw) {
    if (!isPlainObject(entry) || !isAgentProvider(entry.provider))
      return { problem: 'must specify an agent for each sandbox' }
    const { root, provider } = entry
    if (
      typeof root !== 'string' ||
      !root.startsWith('/') ||
      root.length > 4096 ||
      root.includes('\0')
    )
      return { problem: 'must specify an absolute project or repository path' }
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!name || name.length > 64 || /\p{Cc}/u.test(name) || name.toLowerCase() === 'default')
      return { problem: 'needs a name other than Default, up to 64 characters' }
    if (
      value.some((item) => item.provider === provider && item.root === root && item.name === name)
    )
      return { problem: `already has a sandbox called ${name} for this agent and folder` }
    const checked = checkAgentProfile(entry)
    if (!('value' in checked) || checked.problem) return { problem: `${name}: ${checked.problem}` }
    value.push({ name, provider, root, ...checked.value })
  }
  return { value }
}

/** A project covers its checkouts; a nested repository covers only its own worktrees. */
export function sandboxRoots(
  project: string,
  cwd: string,
  trees: ProjectWorktrees | undefined
): string[] {
  const repository = innerRepositoryOf(trees, cwd)
  return [...new Set([project, repository ?? project, cwd])]
}
