import { describe, expect, it } from 'vitest'
import type { AttentionSource, AttentionView } from '../../../shared/github-attention-api'
import {
  accountConfirmed,
  type GitHubTerminalLink,
  linksAfterView,
  linkTerminal,
  sameTarget
} from './github-terminal-links'

const ada = { host: 'github.com', login: 'ada' }
const grace = { host: 'github.com', login: 'grace' }

const issue = (key: string, id: string | null) => ({ kind: 'issue' as const, key, id })

const link = (
  terminalId: string,
  subject: GitHubTerminalLink['subject'],
  account = ada
): GitHubTerminalLink => ({ account, subject, terminalId, generation: 1 })

const ready = (accounts: { host: string; login: string; stopped?: string[] }[]): AttentionView => ({
  status: 'ready',
  workspaceRepositories: [],
  sources: accounts.map(({ stopped = [], ...account }): AttentionSource => ({
    account,
    syncedAt: null,
    problem: null,
    total: 0,
    items: [],
    incoming: {
      syncedAt: null,
      problem: null,
      owned: [],
      ownedTotal: 0,
      stopped,
      repositories: []
    },
    triage: {},
    visibility: { status: 'ready', ignored: [], hidden: [] }
  }))
})

describe('GitHub terminal links', () => {
  it('match an issue whether Incoming or Created by me shows it, but not a reused name', () => {
    const incoming = { account: ada, subject: issue('github.com/Ada/Tool#7', 'I_1') }
    expect(
      sameTarget(incoming, { account: ada, subject: issue('github.com/ada/tool#7', null) })
    ).toBe(true)
    expect(
      sameTarget(incoming, { account: ada, subject: issue('github.com/ada/tool#7', 'I_2') })
    ).toBe(false)
    expect(
      sameTarget(incoming, {
        account: ada,
        subject: { kind: 'pull-request', key: 'github.com/ada/tool#7', id: 'I_1' }
      })
    ).toBe(false)
    expect(sameTarget(incoming, { account: grace, subject: incoming.subject })).toBe(false)
    expect(
      sameTarget(
        { account: ada, subject: { kind: 'security', repository: 'Ada/Tool' } },
        { account: ada, subject: { kind: 'security', repository: 'ada/tool' } }
      )
    ).toBe(true)
  })

  it('tie a terminal to several items, each once per workspace', () => {
    const first = link('t1', issue('github.com/ada/tool#7', null))
    const second = link('t1', { kind: 'security', repository: 'ada/tool' })
    const links = linkTerminal(linkTerminal([first], second), { ...first })
    expect(links).toEqual([first, second])
    expect(linkTerminal(links, { ...first, generation: 2 })).toHaveLength(3)
  })

  it('go with an account gh no longer confirms, and alerts with their repository’s tracking', () => {
    const ours = link('t1', issue('github.com/ada/tool#7', null))
    const alerts = link('t2', { kind: 'security', repository: 'ada/tool' })
    const theirs = link('t3', issue('github.com/grace/app#1', null), grace)
    const links = [ours, alerts, theirs]
    expect(linksAfterView(links, ready([ada]))).toEqual([ours, alerts])
    expect(linksAfterView(links, ready([{ ...ada, stopped: ['Ada/Tool'] }, grace]))).toEqual([
      ours,
      theirs
    ])
    expect(linksAfterView(links, { status: 'signed-out' })).toEqual([])
    expect(linksAfterView(links, { status: 'no-gh' })).toEqual([])
  })

  it('stay, hidden, while nothing confirms the account either way', () => {
    const links = [link('t1', issue('github.com/ada/tool#7', null))]
    expect(linksAfterView(links, null)).toEqual(links)
    expect(linksAfterView(links, { status: 'failed', message: 'offline' })).toEqual(links)
    expect(accountConfirmed(null, ada)).toBe(false)
    expect(accountConfirmed({ status: 'failed', message: 'offline' }, ada)).toBe(false)
    expect(accountConfirmed(ready([grace]), ada)).toBe(false)
    expect(accountConfirmed(ready([ada]), ada)).toBe(true)
  })
})
