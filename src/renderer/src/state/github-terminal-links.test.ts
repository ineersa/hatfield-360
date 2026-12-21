import { describe, expect, it } from 'vitest'
import type { AttentionSource, AttentionView } from '../../../shared/github-attention-api'
import type { DependabotCoverage, DependabotSource } from '../../../shared/dependabot-api'
import {
  accountConfirmed,
  type GitHubTerminalLink,
  linksAfterAlerts,
  linksAfterView,
  linkTerminal,
  matchingLinkedReturn,
  sameTarget
} from './github-terminal-links'

const ada = { host: 'github.com', login: 'ada' }
const grace = { host: 'github.com', login: 'grace' }
const onlyT1Live = (id: string) => id === 't1'
const noneLive = () => false

const issue = (key: string, id: string | null) => ({ kind: 'issue' as const, key, id })
const alerts = (repository: string, id: string | null) => ({
  kind: 'security' as const,
  repository,
  id
})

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

/** A read of the account's alerts, each repository's coverage as given. */
const alertsRead = (
  account: { host: string; login: string },
  repositories: { repository: string; id: string | null; coverage: DependabotCoverage }[]
): DependabotSource => ({
  account,
  syncedAt: null,
  problem: null,
  repositories: repositories.map((each) => ({ ...each, total: null, alerts: [] })),
  snoozes: {}
})

describe('GitHub terminal links', () => {
  it('name an item by GitHub’s id alone: under Incoming or Created by me, renamed or not', () => {
    const incoming = { account: ada, subject: issue('github.com/ada/tool#7', 'I_1') }
    expect(
      sameTarget(incoming, { account: ada, subject: issue('github.com/ada/tool#7', 'I_1') })
    ).toBe(true)
    expect(
      sameTarget(incoming, { account: ada, subject: issue('github.com/ada/renamed#7', 'I_1') })
    ).toBe(true)
    expect(sameTarget(incoming, { account: grace, subject: incoming.subject })).toBe(false)
    expect(
      sameTarget(incoming, {
        account: ada,
        subject: { kind: 'pull-request', key: 'github.com/ada/tool#7', id: 'I_1' }
      })
    ).toBe(false)
  })

  it('never match a reused name, or an item read without an id', () => {
    const old = { account: ada, subject: issue('github.com/ada/tool#7', 'I_1') }
    expect(sameTarget(old, { account: ada, subject: issue('github.com/ada/tool#7', 'I_2') })).toBe(
      false
    )
    expect(sameTarget(old, { account: ada, subject: issue('github.com/ada/tool#7', null) })).toBe(
      false
    )
    const unproven = { account: ada, subject: issue('github.com/ada/tool#7', null) }
    expect(sameTarget(unproven, unproven)).toBe(false)
    const repository = { account: ada, subject: alerts('ada/tool', 'R_1') }
    expect(sameTarget(repository, { account: ada, subject: alerts('ada/tool', 'R_2') })).toBe(false)
    expect(sameTarget(repository, { account: ada, subject: alerts('Ada/Moved', 'R_1') })).toBe(true)
  })

  it('tie a terminal to several items, each once per workspace', () => {
    const first = link('t1', issue('github.com/ada/tool#7', 'I_1'))
    const second = link('t1', alerts('ada/tool', 'R_1'))
    const links = linkTerminal(linkTerminal([first], second), { ...first })
    expect(links).toEqual([first, second])
    expect(linkTerminal(links, { ...first, generation: 2 })).toHaveLength(3)
  })

  it('go with an account gh no longer confirms, and alerts with their repository’s tracking', () => {
    const ours = link('t1', issue('github.com/ada/tool#7', 'I_1'))
    const tracked = link('t2', alerts('ada/tool', 'R_1'))
    const theirs = link('t3', issue('github.com/grace/app#1', 'I_9'), grace)
    const links = [ours, tracked, theirs]
    expect(linksAfterView(links, ready([ada]))).toEqual([ours, tracked])
    expect(linksAfterView(links, ready([{ ...ada, stopped: ['Ada/Tool'] }, grace]))).toEqual([
      ours,
      theirs
    ])
    expect(linksAfterView(links, { status: 'signed-out' })).toEqual([])
    expect(linksAfterView(links, { status: 'no-gh' })).toEqual([])
  })

  it('stay, hidden, while nothing confirms the account either way', () => {
    const links = [link('t1', issue('github.com/ada/tool#7', 'I_1'))]
    expect(linksAfterView(links, null)).toEqual(links)
    expect(linksAfterView(links, { status: 'failed', message: 'offline' })).toEqual(links)
    expect(accountConfirmed(null, ada)).toBe(false)
    expect(accountConfirmed({ status: 'failed', message: 'offline' }, ada)).toBe(false)
    expect(accountConfirmed(ready([grace]), ada)).toBe(false)
    expect(accountConfirmed(ready([ada]), ada)).toBe(true)
  })

  it('go with alerts GitHub refused to the account, and only then', () => {
    const tool = link('t1', alerts('ada/tool', 'R_1'))
    const issueLink = link('t2', issue('github.com/ada/tool#7', 'I_1'))
    const links = [tool, issueLink]
    expect(
      linksAfterAlerts(links, [
        alertsRead(ada, [{ repository: 'Ada/Tool', id: null, coverage: 'no-access' }])
      ])
    ).toEqual([issueLink])
    expect(
      linksAfterAlerts(links, [
        alertsRead(ada, [{ repository: 'ada/moved', id: 'R_1', coverage: 'no-access' }])
      ])
    ).toEqual([issueLink])
    for (const coverage of ['unavailable', 'unread'] as const)
      expect(
        linksAfterAlerts(links, [alertsRead(ada, [{ repository: 'ada/tool', id: null, coverage }])])
      ).toEqual(links)
    expect(
      linksAfterAlerts(links, [
        alertsRead(grace, [{ repository: 'ada/tool', id: null, coverage: 'no-access' }])
      ])
    ).toEqual(links)
  })

  it('restores a linked Attention row only for the same confirmed account, live link, and visible id', () => {
    const subject = issue('github.com/ada/tool#7', 'I_1')
    const pending = { account: ada, subject, terminalId: 't1', generation: 1 }
    const links = [link('t1', subject, ada)]
    const visible = [{ account: ada, item: issue('github.com/ada/renamed#7', 'I_1') }]

    expect(matchingLinkedReturn(pending, ready([ada]), links, visible, 1, onlyT1Live)).toBe(
      'github.com/ada/renamed#7'
    )
    // Wrong account, unconfirmed view, dead terminal, unlinked terminal, different generation, hidden item, or changed id.
    expect(matchingLinkedReturn(pending, ready([grace]), links, visible, 1, onlyT1Live)).toBe(null)
    expect(matchingLinkedReturn(pending, null, links, visible, 1, onlyT1Live)).toBe(null)
    expect(matchingLinkedReturn(pending, ready([ada]), links, visible, 1, noneLive)).toBe(null)
    expect(matchingLinkedReturn(pending, ready([ada]), [], visible, 1, onlyT1Live)).toBe(null)
    expect(matchingLinkedReturn(pending, ready([ada]), links, visible, 2, onlyT1Live)).toBe(null)
    expect(matchingLinkedReturn(pending, ready([ada]), links, [], 1, onlyT1Live)).toBe(null)
    expect(
      matchingLinkedReturn(
        pending,
        ready([ada]),
        links,
        [{ account: ada, item: issue('github.com/ada/tool#7', 'I_2') }],
        1,
        onlyT1Live
      )
    ).toBe(null)
  })
})
