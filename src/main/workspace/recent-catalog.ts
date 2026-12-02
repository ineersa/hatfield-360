import type { AgentProvider } from '../../shared/agent-api'
import type { RecentCatalog } from '../../shared/recent-conversation'
import type { WorkspaceView } from '../../shared/workspace-api'
import { worktreeStore } from '../git/worktree-store'
import { settingsStore } from '../settings/settings-store'
import { listClaudeCatalog } from './claude-catalog'
import { listHatfieldCatalog } from './hatfield-catalog'

/** Recent history of the workspace's folders, newest first: what the sidebar's Recent list shows. */
export async function listRecentCatalog(
  folders: WorkspaceView['folders'],
  provider?: AgentProvider,
  sessionId?: string
): Promise<RecentCatalog> {
  const projects = worktreeStore.view()
  const now = Date.now()
  const [claude, hatfield] = await Promise.all([
    provider === 'hatfield'
      ? Promise.resolve({ sessions: [], errors: [] })
      : listClaudeCatalog(folders, projects, now, sessionId).then(
          (sessions) => ({ sessions, errors: [] }),
          () => ({
            sessions: [],
            errors: ['Claude: could not read the session catalog.']
          })
        ),
    provider === 'claude'
      ? Promise.resolve({ sessions: [], errors: [], scopeAliases: new Map<string, string>() })
      : settingsStore.agentProfile('hatfield').then(
          (profile) => listHatfieldCatalog(folders, projects, profile, now),
          // The catalog runs the profile's program: with no usable profile nothing is run.
          (error: unknown) => ({
            sessions: [],
            errors: [error instanceof Error ? error.message : String(error)],
            scopeAliases: new Map<string, string>()
          })
        )
  ])
  return {
    sessions: [...claude.sessions, ...hatfield.sessions].toSorted(
      (a, b) => b.lastModified - a.lastModified
    ),
    errors: [...claude.errors, ...hatfield.errors],
    scopeAliases: hatfield.scopeAliases
  }
}
