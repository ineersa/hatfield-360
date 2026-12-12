import type { AgentSession } from '../../../shared/agent-api'
import { pinKey } from '../../../shared/pinned-session'

/** A running agent asking for input whose conversation the user hasn't muted. */
function isWaiting(session: AgentSession, muted: readonly string[]): boolean {
  if (session.process !== 'running' || session.wait === null) return false
  const key = pinKey(session)
  // A pane its lead started muted is muted once its conversation is reported.
  if (key === null) return session.initiallyMuted !== true
  return !muted.includes(key)
}

/** The unmuted agents waiting for input, in the order the panel lists them (newest first). */
export function waitingAgents(
  sessions: readonly AgentSession[],
  muted: readonly string[]
): AgentSession[] {
  return sessions.filter((session) => isWaiting(session, muted))
}

/** What the status bar counts: agents at work, and unmuted ones waiting for the user. */
export function agentSummary(
  sessions: readonly AgentSession[],
  muted: readonly string[]
): { working: number; needsInput: number } {
  return {
    working: sessions.filter(
      (session) =>
        session.process !== 'exited' && session.activity === 'working' && session.wait === null
    ).length,
    needsInput: waitingAgents(sessions, muted).length
  }
}

/**
 * The waiting agents in the order a jump tries them: from the one after `current` (the pane on
 * screen), so repeated jumps visit each in turn, else from the first.
 */
export function waitingCycle(
  sessions: readonly AgentSession[],
  muted: readonly string[],
  current: string | null
): AgentSession[] {
  const waiting = waitingAgents(sessions, muted)
  const start = waiting.findIndex((session) => session.terminalId === current) + 1
  return [...waiting.slice(start), ...waiting.slice(0, start)]
}
