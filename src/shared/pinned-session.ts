import { conversationKey } from './recent-conversation'
import type { AgentSession } from './agent-api'

/**
 * Names a pinned conversation: it follows the conversation across resume and restart, not the
 * pane it runs in. Hatfield numbers its sessions per folder, so the folder it resumes in is part of it.
 */
export function pinKey(
  session: Pick<AgentSession, 'provider' | 'providerSessionId'> & {
    cwd: string | null
    resumeCwd?: string
  }
): string | null {
  return conversationKey(session)
}
