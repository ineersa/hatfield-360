import { describe, expect, it } from 'vitest'
import type { AttentionItem, AttentionSource } from './github-attention-api'
import { BRIEF_ITEM_LIMIT, briefBasis, briefEntries } from './github-brief'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const MARKS = { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false }

const item = (
  number: number,
  changes: Partial<AttentionItem> = {},
  repository = 'acme/widgets'
): AttentionItem => ({
  key: `github.com/${repository}#${number}`,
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
  checks: { state: 'none', failing: [], total: 0, partial: false },
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: [],
  reviewsPartial: false,
  activityAt: '2026-12-12T09:00:00Z',
  marks: MARKS,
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
  ...changes
})

const keys = (sources: AttentionSource[], query = '', repository?: string): string[] =>
  briefEntries(
    sources,
    repository === undefined ? { kind: 'all' } : { kind: 'repository', repository },
    query,
    [],
    NOW
  ).entries.map((entry) => entry.item.key)

describe('briefEntries', () => {
  it('covers only what Needs you shows: not waiting, quiet or set-aside items', () => {
    const sources = [
      source(
        [
          item(1),
          item(2, { reason: 'awaiting-review' }),
          item(3, { reason: 'approved', activityAt: '2026-10-01T00:00:00Z' }),
          item(4, { reason: 'new-reply' })
        ],
        {
          triage: { 'github.com/acme/widgets#4': { action: 'reviewed', until: null, marks: MARKS } }
        }
      )
    ]
    expect(keys(sources)).toEqual(['github.com/acme/widgets#1'])
  })

  it('follows the scope and the search, as the queue does', () => {
    const sources = [source([item(1, { title: 'Fix login' }), item(2), item(3, {}, 'acme/other')])]
    expect(keys(sources, 'login')).toEqual(['github.com/acme/widgets#1'])
    expect(keys(sources, '', 'github.com/acme/other')).toEqual(['github.com/acme/other#3'])
  })

  it('takes the most pressing first, up to the limit, and counts the rest', () => {
    const many = Array.from({ length: BRIEF_ITEM_LIMIT + 3 }, (_, index) =>
      item(index + 1, {
        reason: index === BRIEF_ITEM_LIMIT + 2 ? 'changes-requested' : 'conflicts'
      })
    )
    const { entries, omitted } = briefEntries([source(many)], { kind: 'all' }, '', [], NOW)
    expect(entries).toHaveLength(BRIEF_ITEM_LIMIT)
    expect(omitted).toBe(3)
    expect(entries[0]?.item.number).toBe(BRIEF_ITEM_LIMIT + 3)
  })
})

const basis = (sources: AttentionSource[]): string =>
  briefBasis(sources, briefEntries(sources, { kind: 'all' }, '', [], NOW).entries)

describe('briefBasis', () => {
  it('is the same for the same queue, and differs after a new read, new activity, triage or another account', () => {
    const items = [item(1), item(2, { reason: 'conflicts' })]
    const before = basis([source(items)])
    expect(basis([source(items)])).toBe(before)
    for (const after of [
      [source(items, { syncedAt: '2026-12-13T11:59:00Z' })],
      [source([item(1, { activityAt: '2026-12-13T10:00:00Z' }), items[1] ?? item(2)])],
      [source([item(1, { reason: 'new-reply' }), items[1] ?? item(2)])],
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
