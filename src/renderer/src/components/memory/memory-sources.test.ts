import { describe, expect, it } from 'vitest'
import type { AgentSession } from '../../../../shared/agent-api'
import type { RecentConversation } from '../../../../shared/recent-conversation'
import { memorySource } from './memory-sources'

const PROJECT = '/work/app'
const WORKTREE = '/work/app-worktrees/issue-7'
const CLAUDE_ID = '0aff2325-55c9-487a-abfe-69bb4349d6ce'

function live(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: 'launch-1',
    terminalId: 'terminal-1',
    provider: 'hatfield',
    providerSessionId: '3',
    title: null,
    project: PROJECT,
    worktree: null,
    cwd: PROJECT,
    process: 'running',
    activity: 'idle',
    runningChildren: 0,
    runningScripts: 0,
    tool: null,
    wait: null,
    outcome: null,
    schedules: null,
    trigger: null,
    peer: null,
    updatedAt: 0,
    ...overrides
  }
}

function recent(overrides: Partial<RecentConversation>): RecentConversation {
  return {
    provider: 'hatfield',
    providerSessionId: '3',
    project: PROJECT,
    title: 'Status server',
    cwd: PROJECT,
    branch: null,
    lastModified: 0,
    ...overrides
  }
}

describe('memorySource', () => {
  it("opens a Hatfield session's running pane only in the project itself, not a worktree's same number", () => {
    const inWorktree = live({ terminalId: 'terminal-w', cwd: WORKTREE, worktree: WORKTREE })
    const inProject = live({ terminalId: 'terminal-p' })
    const hit = { provider: 'hatfield' as const, sessionId: '3', at: 5 }
    expect(memorySource(hit, PROJECT, [inWorktree], [], new Map()).kind).toBe('older')
    expect(memorySource(hit, PROJECT, [inWorktree, inProject], [], new Map())).toEqual({
      kind: 'live',
      session: inProject
    })
  })

  it('offers no resume for a session of a harness turned off, but still its running pane', () => {
    const entry = recent({ provider: 'claude', providerSessionId: CLAUDE_ID })
    const running = live({ provider: 'claude', providerSessionId: CLAUDE_ID })
    const hit = { provider: 'claude' as const, sessionId: CLAUDE_ID, at: 5 }
    expect(memorySource(hit, PROJECT, [], [entry], new Map(), ['hatfield'])).toEqual({
      kind: 'unknown',
      provider: 'claude'
    })
    expect(memorySource(hit, PROJECT, [running], [entry], new Map(), ['hatfield'])).toEqual({
      kind: 'live',
      session: running
    })
  })

  it('prefers a running pane to Recent history and ignores exited panes', () => {
    const entry = recent({ provider: 'claude', providerSessionId: CLAUDE_ID })
    const exited = live({ provider: 'claude', providerSessionId: CLAUDE_ID, process: 'exited' })
    const running = live({ provider: 'claude', providerSessionId: CLAUDE_ID.toUpperCase() })
    const hit = { provider: 'claude' as const, sessionId: CLAUDE_ID, at: 5 }
    expect(memorySource(hit, PROJECT, [exited], [entry], new Map())).toEqual({
      kind: 'history',
      entry
    })
    expect(memorySource(hit, PROJECT, [exited, running], [entry], new Map())).toEqual({
      kind: 'live',
      session: running
    })
  })

  it('matches Hatfield history recorded under a symlinked project path', () => {
    const entry = recent({ resumeCwd: '/home/me/app', cwd: '/home/me/app' })
    const aliases = new Map([
      ['/home/me/app', '/work/app'],
      [PROJECT, '/work/app']
    ])
    expect(
      memorySource({ provider: 'hatfield', sessionId: '3', at: 5 }, PROJECT, [], [entry], aliases)
    ).toEqual({ kind: 'history', entry })
  })

  it("never offers another project's Claude session or a source of unknown shape", () => {
    const elsewhere = recent({
      provider: 'claude',
      providerSessionId: CLAUDE_ID,
      project: '/work/other'
    })
    expect(
      memorySource(
        { provider: 'claude', sessionId: CLAUDE_ID, at: 5 },
        PROJECT,
        [],
        [elsewhere],
        new Map()
      )
    ).toEqual({ kind: 'unknown', provider: 'claude' })
    expect(
      memorySource({ provider: null, sessionId: 'run-7', at: 5 }, PROJECT, [], [], new Map())
    ).toEqual({ kind: 'unknown', provider: null })
  })

  it('offers a session Recent no longer lists for resuming by its ID in the project', () => {
    const listed = recent({ providerSessionId: '4' })
    expect(
      memorySource(
        { provider: 'hatfield', sessionId: '3', at: 5 },
        PROJECT,
        [],
        [listed],
        new Map()
      )
    ).toEqual({
      kind: 'older',
      entry: {
        provider: 'hatfield',
        providerSessionId: '3',
        project: PROJECT,
        title: null,
        cwd: PROJECT,
        branch: null,
        lastModified: 5
      }
    })
    expect(
      memorySource(
        { provider: 'claude', sessionId: CLAUDE_ID.toUpperCase(), at: 5 },
        PROJECT,
        [],
        [],
        new Map()
      )
    ).toMatchObject({ kind: 'older', entry: { provider: 'claude', providerSessionId: CLAUDE_ID } })
  })
})
