import { realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import type { AgentCheckout } from '../../shared/agent-checkout'
import { agentFolders, projectRepositories } from '../../shared/project-repositories'
import type { ProjectWorktrees } from '../../shared/worktree-api'

/**
 * The folders an agent of the projects may start in that `match` accepts, with what it answered:
 * each project's folder, its repositories and their working trees, each once however many paths
 * reach it. Null refuses a folder.
 */
export async function projectCheckouts<T>(
  projects: readonly ProjectWorktrees[],
  match: (cwd: string) => Promise<T | null>
): Promise<{ checkout: AgentCheckout; matched: T }[]> {
  const found: { checkout: AgentCheckout; matched: T }[] = []
  const seen = new Set<string>()
  for (const project of projects) {
    const branches = new Map<string, string | null>()
    for (const each of projectRepositories(project)) {
      if (each.status !== 'git') continue
      for (const tree of each.worktrees) {
        const resolved = await realpath(tree.path).catch(() => null)
        if (resolved !== null) branches.set(resolved, tree.branch)
      }
    }
    // Paths as launches accept them; the project's own folder first, as the workspace names it.
    for (const cwd of new Set([project.folder, ...agentFolders(project)])) {
      const resolved = await realpath(cwd).catch(() => null)
      if (resolved === null || seen.has(resolved)) continue
      seen.add(resolved)
      const matched = await match(cwd)
      if (matched === null) continue
      const branch = branches.get(resolved) ?? null
      found.push({
        checkout: { project: project.folder, cwd, name: basename(cwd), branch },
        matched
      })
    }
  }
  return found
}
