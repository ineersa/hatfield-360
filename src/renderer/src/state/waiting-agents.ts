import type { AgentSession } from '../../../shared/agent-api'
import { pinKey } from '../../../shared/pinned-session'

/** A running agent asking for input whose conversation the user hasn't muted. */
function isWaiting(session: AgentSession, muted: readonly string[]): boolean {
  if (session.process !== 'running' || session.wait === null) return false
  const key = pinKey(session)
  return key === null || !muted.includes(key)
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
 * The waiting agent to show next: the one after `current` (the pane on screen), so repeated jumps
 * visit each in turn, else the first. Null when none waits.
 */
export function nextWaitingAgent(
  sessions: readonly AgentSession[],
  muted: readonly string[],
  current: string | null
): AgentSession | null {
  const waiting = waitingAgents(sessions, muted)
  const index = waiting.findIndex((session) => session.terminalId === current)
  return waiting[(index + 1) % waiting.length] ?? null
}
