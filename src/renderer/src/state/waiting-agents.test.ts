import { expect, test } from 'vitest'
import type { AgentSession } from '../../../shared/agent-api'
import { agentSummary, nextWaitingAgent } from './waiting-agents'

function session(
  terminalId: string,
  state: Partial<Pick<AgentSession, 'process' | 'activity' | 'wait' | 'providerSessionId'>>
): AgentSession {
  return {
    id: `record-${terminalId}`,
    terminalId,
    provider: 'claude',
    providerSessionId: `${terminalId}-0000`,
    title: null,
    project: '/work/api',
    worktree: null,
    cwd: '/work/api',
    process: 'running',
    activity: 'idle',
    runningChildren: null,
    runningScripts: null,
    tool: null,
    wait: null,
    outcome: null,
    schedules: null,
    trigger: null,
    peer: null,
    updatedAt: 0,
    ...state
  }
}

// Newest first, as the agent session store keeps them.
const sessions = [
  session('t5', { activity: 'working' }),
  session('t4', { activity: 'working', wait: 'question' }),
  session('t3', { wait: 'permission' }),
  session('t2', { wait: 'permission', process: 'exited' }),
  session('t1', { activity: 'working', wait: 'external-input' }),
  session('t0', { activity: 'working', process: 'exited' })
]
const mutedT3 = ['["claude","t3-0000",null]']

test('counts working agents apart from waiting ones, and leaves out exited and muted waits', () => {
  expect(agentSummary(sessions, [])).toEqual({ working: 1, needsInput: 3 })
  expect(agentSummary(sessions, mutedT3)).toEqual({ working: 1, needsInput: 2 })
})

test('a waiting agent without a reported conversation cannot be muted, so it still counts', () => {
  const unreported = session('t9', { wait: 'question', providerSessionId: null })
  expect(agentSummary([unreported], mutedT3)).toEqual({ working: 0, needsInput: 1 })
})

test('repeated jumps visit each unmuted waiting agent in list order, then wrap', () => {
  expect(nextWaitingAgent(sessions, mutedT3, null)?.terminalId).toBe('t4')
  expect(nextWaitingAgent(sessions, mutedT3, 't4')?.terminalId).toBe('t1')
  expect(nextWaitingAgent(sessions, mutedT3, 't1')?.terminalId).toBe('t4')
})

test('from a pane that is not waiting the jump starts at the first waiting agent', () => {
  expect(nextWaitingAgent(sessions, [], 't5')?.terminalId).toBe('t4')
})

test('nothing to jump to when no unmuted agent waits', () => {
  const quiet = [
    session('t5', { activity: 'working' }),
    session('t2', { wait: 'permission', process: 'exited' })
  ]
  expect(nextWaitingAgent(quiet, [], null)).toBeNull()
  expect(nextWaitingAgent([session('t3', { wait: 'permission' })], mutedT3, null)).toBeNull()
})
