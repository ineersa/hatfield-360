import { describe, expect, it } from 'vitest'
import { queueGroups, setAside, snoozeUntil } from './github-attention'
import type {
  AttentionItem,
  AttentionMarks,
  AttentionSource,
  AttentionTriage
} from './github-attention-api'

const NOW = Date.parse('2026-12-13T12:00:00Z')

const marks = (changes: Partial<AttentionMarks> = {}): AttentionMarks => ({
  responseAt: '2026-12-10T09:00:00Z',
  changeRequests: ['review:41'],
  failingChecks: ['run:11'],
  conflicting: false,
  ...changes
})

const item = (number: number, changes: Partial<AttentionItem> = {}): AttentionItem => ({
  key: `github.com/acme/widgets#${number}`,
  kind: 'pull-request',
  host: 'github.com',
  repository: 'acme/widgets',
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/widgets/pull/${number}`,
  draft: false,
  group: 'needs-you',
  reason: 'changes-requested',
  quote: null,
  responses: [],
  responsesPartial: false,
  checks: { state: 'failing', failing: ['lint'], total: 3, partial: false },
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: ['lin'],
  activityAt: '2026-12-10T09:00:00Z',
  marks: marks(),
  ...changes
})

const reviewed: AttentionTriage = { action: 'reviewed', until: null, marks: marks() }

describe('setAside', () => {
  it('keeps a reviewed item aside until something new: not for checks turning green', () => {
    const green = item(7, { marks: marks({ failingChecks: [] }) })
    expect(setAside(reviewed, green, NOW)).toBe(true)
    expect(setAside(reviewed, item(7, { marks: marks({ changeRequests: [] }) }), NOW)).toBe(true)
  })

  it('brings it back for a newer response, another request for changes, a new failing run or a conflict', () => {
    for (const changes of [
      { responseAt: '2026-12-12T09:00:00Z' },
      { changeRequests: ['review:41', 'review:57'] },
      // The same check failing again on the same commit is a new run.
      { failingChecks: ['run:12'] },
      { conflicting: true }
    ])
      expect(setAside(reviewed, item(7, { marks: marks(changes) }), NOW)).toBe(false)
  })

  it('ends a snooze when it runs out, even with nothing new', () => {
    const snoozed: AttentionTriage = {
      ...reviewed,
      action: 'snoozed',
      until: '2026-12-13T09:00:00Z'
    }
    expect(setAside(snoozed, item(7), Date.parse('2026-12-13T08:59:00Z'))).toBe(true)
    expect(setAside(snoozed, item(7), NOW)).toBe(false)
  })
})

describe('snoozeUntil', () => {
  it('ends at 9:00 local time the next morning, or a week later', () => {
    const evening = new Date(2026, 11, 13, 22, 30)
    expect(snoozeUntil('tomorrow', evening)).toBe(new Date(2026, 11, 14, 9, 0).toISOString())
    expect(snoozeUntil('week', evening)).toBe(new Date(2026, 11, 20, 9, 0).toISOString())
  })
})

const source = (
  items: AttentionItem[],
  triage: AttentionSource['triage'] = {}
): AttentionSource => ({
  account: { host: 'github.com', login: 'ada' },
  syncedAt: '2026-12-13T11:00:00Z',
  problem: null,
  total: items.length,
  items,
  triage
})
const numbers = (entries: { item: AttentionItem }[]) => entries.map((entry) => entry.item.number)

describe('queueGroups', () => {
  it('groups by who acts, sets aside triaged items and finds by title, repository or number', () => {
    const items = [
      item(1, { group: 'waiting', reason: 'approved' }),
      item(2),
      item(3, { reason: 'new-reply', repository: 'acme/gears', key: 'github.com/acme/gears#3' }),
      item(4, { group: 'quiet', reason: 'awaiting-review', title: 'Faster search' })
    ]
    const sources = [source(items, { 'github.com/acme/widgets#2': reviewed })]
    const all = queueGroups(sources, { kind: 'all' }, '', [], NOW)
    expect([all['needs-you'], all.waiting, all.quiet, all['set-aside']].map(numbers)).toEqual([
      [3],
      [1],
      [4],
      [2]
    ])
    expect(numbers(queueGroups(sources, { kind: 'all' }, 'gears#3', [], NOW)['needs-you'])).toEqual(
      [3]
    )
    expect(numbers(queueGroups(sources, { kind: 'all' }, 'SEARCH', [], NOW).quiet)).toEqual([4])
    const workspace = queueGroups(
      sources,
      { kind: 'workspace' },
      '',
      ['github.com/acme/gears'],
      NOW
    )
    expect(Object.values(workspace).flatMap(numbers)).toEqual([3])
  })
})
