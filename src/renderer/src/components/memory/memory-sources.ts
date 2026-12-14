import type { AgentProvider, AgentSession } from '../../../../shared/agent-api'
import type { MemoryHit } from '../../../../shared/memory-search-api'
import {
  conversationKey,
  matchingConversationKeys,
  type RecentConversation
} from '../../../../shared/recent-conversation'

/** What the app knows about the session a memory came from. */
export type MemorySource =
  | { kind: 'live'; session: AgentSession }
  | { kind: 'history'; entry: RecentConversation }
  /** Not in Recent, which lists 14 days: resumable by its ID if the provider still has it. */
  | { kind: 'older'; entry: RecentConversation }
  | { kind: 'unknown'; provider: AgentProvider | null }

/**
 * Matches a memory's source session to a running pane or a resumable conversation in the searched
 * project: one Recent lists, else the session ID itself, which main looks up when resuming. Hatfield numbers repeat across folders, so they match only in the project
 * itself (Librarian never observes linked worktrees); Claude IDs are unique but stay project-scoped.
 */
export function memorySource(
  hit: Pick<MemoryHit, 'provider' | 'sessionId' | 'at'>,
  project: string,
  live: readonly AgentSession[],
  recent: readonly RecentConversation[],
  scopeAliases: ReadonlyMap<string, string>,
  /** The harnesses on in Settings: a session of another can't be resumed. */
  enabled?: readonly AgentProvider[]
): MemorySource {
  const { provider } = hit
  if (!provider) return { kind: 'unknown', provider }
  const keys = matchingConversationKeys(
    { provider, providerSessionId: hit.sessionId, cwd: project },
    scopeAliases
  )
  const matches = (identity: Parameters<typeof conversationKey>[0], from: string | null) => {
    const key = conversationKey(identity, scopeAliases)
    return key !== null && keys.has(key) && (provider === 'hatfield' || from === project)
  }
  const session = live.find(
    (candidate) => candidate.process === 'running' && matches(candidate, candidate.project)
  )
  if (session) return { kind: 'live', session }
  if (enabled && !enabled.includes(provider)) return { kind: 'unknown', provider }
  const entry = recent.find((candidate) => matches(candidate, candidate.project))
  if (entry) return { kind: 'history', entry }
  const id = provider === 'hatfield' ? hit.sessionId : hit.sessionId.toLowerCase()
  // A Claude session Recent lists under another project isn't this project's to resume.
  if (recent.some((other) => other.provider === provider && other.providerSessionId === id))
    return { kind: 'unknown', provider }
  return {
    kind: 'older',
    entry: {
      provider,
      providerSessionId: id,
      project,
      title: null,
      cwd: project,
      branch: null,
      lastModified: hit.at
    }
  }
}
