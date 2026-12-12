import { expect, test } from 'vitest'
import type { AgentSession } from '../../../shared/agent-api'
import { agentSummary, waitingCycle } from './waiting-agents'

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

test('a waiting agent without a reported conversation counts, unless its lead started it muted', () => {
  const unreported = session('t9', { wait: 'question', providerSessionId: null })
  expect(agentSummary([unreported], mutedT3)).toEqual({ working: 0, needsInput: 1 })
  expect(agentSummary([{ ...unreported, initiallyMuted: true }], [])).toEqual({
    working: 0,
    needsInput: 0
  })
})

const order = (cycle: AgentSession[]) => cycle.map((each) => each.terminalId)

test('jumps try each unmuted waiting agent from the one after the shown pane, wrapping round', () => {
  expect(order(waitingCycle(sessions, mutedT3, null))).toEqual(['t4', 't1'])
  expect(order(waitingCycle(sessions, mutedT3, 't4'))).toEqual(['t1', 't4'])
  expect(order(waitingCycle(sessions, [], 't3'))).toEqual(['t1', 't4', 't3'])
})

test('from a pane that is not waiting the jump starts at the first waiting agent', () => {
  expect(order(waitingCycle(sessions, [], 't5'))).toEqual(['t4', 't3', 't1'])
})

test('nothing to jump to when no unmuted agent waits', () => {
  const quiet = [
    session('t5', { activity: 'working' }),
    session('t2', { wait: 'permission', process: 'exited' })
  ]
  expect(waitingCycle(quiet, [], null)).toEqual([])
  expect(waitingCycle([session('t3', { wait: 'permission' })], mutedT3, null)).toEqual([])
})
