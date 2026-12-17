import { describe, expect, it } from 'vitest'
import type { ItemFilter } from './github-attention'
import type {
  AttentionItem,
  AttentionSource,
  IssueItem,
  PullRequestItem
} from './github-attention-api'
import {
  BRIEF_ITEM_LIMIT,
  briefAgentOf,
  briefBasis,
  briefEntries,
  sameBriefAgent
} from './github-brief'
import { DEFAULT_SETTINGS, type Settings } from './settings-api'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const MARKS = { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false }

const pr = (
  number: number,
  changes: Partial<PullRequestItem> = {},
  repository = 'acme/widgets'
): PullRequestItem => ({
  key: `github.com/${repository}#${number}`,
  id: null,
  repositoryId: null,
  kind: 'pull-request',
  host: 'github.com',
  repository,
  number,
  title: `Change ${number}`,
  url: `https://github.com/${repository}/pull/${number}`,
  draft: false,
  reason: 'changes-requested',
  quote: null,
  responses: [],
  responsesPartial: false,
  checks: { state: 'none', failing: [], total: 0, partial: false, verdict: 'none' },
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: [],
  reviewsPartial: false,
  activityAt: '2026-12-12T09:00:00Z',
  marks: MARKS,
  ...changes
})

const issue = (number: number, changes: Partial<IssueItem> = {}): IssueItem => ({
  key: `github.com/acme/widgets#${number}`,
  id: null,
  repositoryId: null,
  kind: 'issue',
  host: 'github.com',
  repository: 'acme/widgets',
  number,
  title: `Report ${number}`,
  url: `https://github.com/acme/widgets/issues/${number}`,
  reason: 'new-issue',
  quote: null,
  responses: [],
  responsesPartial: false,
  activityAt: '2026-12-12T08:00:00Z',
  marks: MARKS,
  author: 'lin',
  createdAt: '2026-12-12T08:00:00Z',
  excerpt: 'It breaks.',
  comments: 0,
  workflow: 'none',
  confirmed: true,
  ...changes
})

const source = (
  items: AttentionItem[],
  changes: Partial<AttentionSource> = {}
): AttentionSource => ({
  account: { host: 'github.com', login: 'octo' },
  syncedAt: '2026-12-13T11:58:00Z',
  problem: null,
  total: items.length,
  items,
  triage: {},
  incoming: {
    syncedAt: '2026-12-13T11:57:00Z',
    problem: null,
    owned: [],
    ownedTotal: 0,
    stopped: [],
    repositories: []
  },
  visibility: { status: 'ready', ignored: [], hidden: [] },
  ...changes
})

const keys = (
  sources: AttentionSource[],
  {
    query = '',
    repository,
    filter = 'all'
  }: { query?: string; repository?: string; filter?: ItemFilter } = {}
): string[] =>
  briefEntries(
    sources,
    {
      scope: repository === undefined ? { kind: 'all' } : { kind: 'repository', repository },
      filter,
      query
    },
    [],
    NOW
  ).entries.map((entry) => entry.item.key)

const ALL = { scope: { kind: 'all' }, filter: 'all', query: '' } as const

describe('briefEntries', () => {
  it('covers only what Needs you shows: not waiting, quiet or set-aside items', () => {
    const sources = [
      source(
        [
          pr(1),
          pr(2, { reason: 'awaiting-review' }),
          pr(3, { reason: 'approved', activityAt: '2026-10-01T00:00:00Z' }),
          pr(4, { reason: 'new-reply' })
        ],
        {
          triage: { 'github.com/acme/widgets#4': { action: 'reviewed', until: null, marks: MARKS } }
        }
      )
    ]
    expect(keys(sources)).toEqual(['github.com/acme/widgets#1'])
  })

  it('follows the scope, the kinds shown and the search, as the queue does', () => {
    const sources = [
      source([pr(1, { title: 'Fix login' }), pr(2), pr(3, {}, 'acme/other'), issue(4)])
    ]
    expect(keys(sources, { query: 'login' })).toEqual(['github.com/acme/widgets#1'])
    expect(keys(sources, { repository: 'github.com/acme/other' })).toEqual([
      'github.com/acme/other#3'
    ])
    // A repository scope picked as another view spells the name: GitHub names ignore case.
    expect(keys(sources, { repository: 'github.com/Acme/Other' })).toEqual([
      'github.com/acme/other#3'
    ])
    expect(keys(sources, { filter: 'issues' })).toEqual(['github.com/acme/widgets#4'])
    expect(keys(sources, { filter: 'pull-requests' })).not.toContain('github.com/acme/widgets#4')
  })

  it('never covers an issue the latest read didn’t confirm, or one that may be a task, and counts the unconfirmed', () => {
    const sources = [
      source([
        issue(1),
        issue(2, { confirmed: false, reason: 'recent-issue' }),
        issue(3, { workflow: 'uncertain' })
      ])
    ]
    expect(keys(sources)).toEqual(['github.com/acme/widgets#1'])
    expect(briefEntries(sources, ALL, [], NOW).unconfirmed).toBe(1)
  })

  it('leaves unconfirmed issues out before the limit, takes the most pressing first, and counts the rest', () => {
    const unconfirmed = Array.from({ length: 5 }, (_, index) =>
      issue(100 + index, { confirmed: false })
    )
    const many = Array.from({ length: BRIEF_ITEM_LIMIT + 3 }, (_, index) =>
      pr(index + 1, {
        reason: index === BRIEF_ITEM_LIMIT + 2 ? 'changes-requested' : 'conflicts'
      })
    )
    const {
      entries,
      omitted,
      unconfirmed: left
    } = briefEntries([source([...unconfirmed, ...many])], ALL, [], NOW)
    expect(entries).toHaveLength(BRIEF_ITEM_LIMIT)
    expect(entries.every(({ item }) => item.kind === 'pull-request')).toBe(true)
    expect(omitted).toBe(3)
    expect(left).toBe(5)
    expect(entries[0]?.item.number).toBe(BRIEF_ITEM_LIMIT + 3)
  })
})

const basis = (sources: AttentionSource[]): string =>
  briefBasis(sources, briefEntries(sources, ALL, [], NOW).entries)

describe('briefBasis', () => {
  it('is the same for the same queue, and differs after a new read of pull requests or issues, new activity, triage or another account', () => {
    const items = [pr(1), pr(2, { reason: 'conflicts' }), issue(3)]
    const before = basis([source(items)])
    expect(basis([source(items)])).toBe(before)
    const fresh = source(items)
    for (const after of [
      [source(items, { syncedAt: '2026-12-13T11:59:00Z' })],
      [source(items, { incoming: { ...fresh.incoming, syncedAt: '2026-12-13T11:59:30Z' } })],
      [source([pr(1, { activityAt: '2026-12-13T10:00:00Z' }), ...items.slice(1)])],
      [source([pr(1, { reason: 'new-reply' }), ...items.slice(1)])],
      [source([...items.slice(0, 2), issue(3, { confirmed: false })])],
      [
        source(items, {
          triage: { 'github.com/acme/widgets#2': { action: 'reviewed', until: null, marks: MARKS } }
        })
      ],
      [source(items, { account: { host: 'github.com', login: 'someone-else' } })]
    ])
      expect(basis(after)).not.toBe(before)
  })
})

const settings = (changes: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  'chat.provider': 'claude',
  'agents.claude': { executable: 'claude', args: [], env: { A: '1', B: '2' } },
  'chat.model': 'haiku',
  'chat.effort': 'medium',
  ...changes
})

describe('briefAgentOf', () => {
  it('takes only the selected agent: its switch, profile and chat model and effort', () => {
    expect(
      briefAgentOf(
        settings({
          'chat.provider': 'hatfield',
          'agents.hatfield.enabled': false,
          'agents.hatfield': { executable: 'hatfield', args: ['--x'], env: {} },
          'chat.hatfield.model': 'acme/model-1',
          'chat.hatfield.effort': 'high'
        })
      )
    ).toEqual({
      provider: 'hatfield',
      enabled: false,
      profile: { executable: 'hatfield', args: ['--x'], env: {} },
      model: 'acme/model-1',
      effort: 'high'
    })
  })
})

describe('sameBriefAgent', () => {
  const before = briefAgentOf(settings())
  const same = (changes: Partial<Settings>): boolean =>
    sameBriefAgent(before, briefAgentOf(settings(changes)))

  it('holds across other settings: the other agent, its switch and models, and unrelated ones', () => {
    expect(
      same({
        'agents.hatfield.enabled': false,
        'agents.hatfield': { executable: 'elsewhere', args: [], env: {} },
        'chat.hatfield.model': 'acme/model-2',
        'terminal.fontSize': 20
      })
    ).toBe(true)
    // The same variables written in another order.
    expect(
      same({ 'agents.claude': { executable: 'claude', args: [], env: { B: '2', A: '1' } } })
    ).toBe(true)
  })

  it('breaks on the selected agent: provider, switch, model, effort, executable, arguments or a variable', () => {
    for (const changes of [
      { 'chat.provider': 'hatfield' },
      { 'agents.claude.enabled': false },
      { 'chat.model': 'sonnet' },
      { 'chat.effort': 'high' },
      { 'agents.claude': { executable: 'wrapper', args: [], env: { A: '1', B: '2' } } },
      { 'agents.claude': { executable: 'claude', args: ['--x'], env: { A: '1', B: '2' } } },
      { 'agents.claude': { executable: 'claude', args: [], env: { A: '1', B: '3' } } },
      { 'agents.claude': { executable: 'claude', args: [], env: { A: '1', C: '2' } } },
      { 'agents.claude': { executable: 'claude', args: [], env: { A: '1' } } }
    ] satisfies Partial<Settings>[])
      expect(same(changes)).toBe(false)
  })
})
