import type { AgentProvider } from '../../shared/agent-api'
import type { RecentCatalog, RecentConversation } from '../../shared/recent-conversation'
import type { WorkspaceView } from '../../shared/workspace-api'
import { worktreeStore } from '../git/worktree-store'
import { settingsStore } from '../settings/settings-store'
import { listClaudeCatalog } from './claude-catalog'
import { findHatfieldSession, listHatfieldCatalog } from './hatfield-catalog'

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

/**
 * A conversation of the workspace's folders by ID, whatever its age: Recent's 14 days limit what is
 * listed, not what can be resumed. `scope` is the folder a Hatfield number belongs to.
 */
export async function findSavedConversation(
  folders: WorkspaceView['folders'],
  provider: AgentProvider,
  sessionId: string,
  scope: string | null
): Promise<RecentConversation | undefined> {
  const projects = worktreeStore.view()
  if (provider === 'claude') {
    const id = sessionId.toLowerCase()
    const sessions = await listClaudeCatalog(folders, projects, Date.now(), id, true)
    return sessions.find((session) => session.providerSessionId === id)
  }
  if (scope === null) return undefined
  const profile = await settingsStore.agentProfile('hatfield')
  return findHatfieldSession(folders, projects, profile, sessionId, scope)
}
