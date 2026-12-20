import { describe, expect, it } from 'vitest'
import {
  attentionStale,
  authoredPrivacy,
  authoredShown,
  compareAttention,
  countOf,
  listedRepository,
  mergedCounts,
  needsYouByRepository,
  nextIdentity,
  queueGroups,
  repositoryIdOf,
  sameScope,
  setAside,
  unresolvedItem,
  snoozeUntil
} from './github-attention'
import type {
  AttentionItem,
  AttentionMarks,
  AttentionSource,
  AttentionTriage,
  AttentionView,
  AuthoredIssue,
  IssueItem,
  PullRequestItem
} from './github-attention-api'

const NOW = Date.parse('2026-12-13T12:00:00Z')

const marks = (changes: Partial<AttentionMarks> = {}): AttentionMarks => ({
  responseAt: '2026-12-10T09:00:00Z',
  changeRequests: ['review:41'],
  failingChecks: ['run:11'],
  conflicting: false,
  ...changes
})

const item = (number: number, changes: Partial<PullRequestItem> = {}): PullRequestItem => ({
  key: `github.com/acme/widgets#${number}`,
  id: null,
  repositoryId: null,
  kind: 'pull-request',
  host: 'github.com',
  repository: 'acme/widgets',
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/widgets/pull/${number}`,
  draft: false,
  reason: 'changes-requested',
  quote: null,
  responses: [],
  responsesPartial: false,
  checks: {
    state: 'failing',
    failing: ['lint'],
    total: 3,
    partial: false,
    verdict: 'failing'
  },
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: ['lin'],
  reviewsPartial: false,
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
  triage,
  incoming: {
    syncedAt: null,
    problem: null,
    owned: [],
    ownedTotal: 0,
    stopped: [],
    repositories: []
  },
  visibility: { status: 'ready', ignored: [], hidden: [] }
})
const numbers = (entries: { item: AttentionItem }[]) => entries.map((entry) => entry.item.number)

describe('queueGroups', () => {
  it('groups by who acts, sets aside triaged items and finds by title, repository or number', () => {
    const items = [
      item(1, { reason: 'approved' }),
      item(2),
      item(3, { reason: 'new-reply', repository: 'acme/gears', key: 'github.com/acme/gears#3' }),
      item(4, {
        reason: 'awaiting-review',
        title: 'Faster search',
        activityAt: '2026-11-20T09:00:00Z'
      })
    ]
    const sources = [source(items, { 'github.com/acme/widgets#2': reviewed })]
    const all = queueGroups(sources, { kind: 'all' }, 'all', '', [], NOW)
    expect([all['needs-you'], all.waiting, all.quiet, all['set-aside']].map(numbers)).toEqual([
      [3],
      [1],
      [4],
      [2]
    ])
    expect(
      numbers(queueGroups(sources, { kind: 'all' }, 'all', 'gears#3', [], NOW)['needs-you'])
    ).toEqual([3])
    expect(numbers(queueGroups(sources, { kind: 'all' }, 'all', 'SEARCH', [], NOW).quiet)).toEqual([
      4
    ])
    const workspace = queueGroups(
      sources,
      { kind: 'workspace' },
      'all',
      '',
      // GitHub names ignore case: a clone's origin may spell them otherwise.
      ['github.com/ACME/Gears'],
      NOW
    )
    expect(Object.values(workspace).flatMap(numbers)).toEqual([3])
  })

  it('judges Quiet and snoozes at the time it is asked, so an open queue moves on by itself', () => {
    const snoozed: AttentionTriage = {
      action: 'snoozed',
      until: '2026-12-14T09:00:00Z',
      marks: marks()
    }
    const sources = [
      source([item(1, { reason: 'approved' }), item(2), item(3, { reason: 'approved' })], {
        'github.com/acme/widgets#3': snoozed
      })
    ]
    const groupsAt = (now: number) => {
      const groups = queueGroups(sources, { kind: 'all' }, 'all', '', [], now)
      return [groups['needs-you'], groups.waiting, groups.quiet, groups['set-aside']].map(numbers)
    }
    expect(groupsAt(NOW)).toEqual([[2], [1], [], [3]])
    // Two weeks on: what waits goes quiet, the snooze is over, what needs the author still does.
    expect(groupsAt(Date.parse('2026-12-24T09:00:00Z'))).toEqual([[2], [], [1, 3], []])
  })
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
  activityAt: '2026-12-12T09:00:00Z',
  marks: { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false },
  author: 'lin',
  createdAt: '2026-12-12T09:00:00Z',
  excerpt: '',
  comments: 0,
  workflow: 'none',
  confirmed: true,
  ...changes
})

describe('incoming issues in the queue', () => {
  it('puts new and recent issues in Needs you and ones that may be tasks apart, whatever their reason, counting neither those nor unconfirmed ones', () => {
    const sources = [
      source([
        item(1, { reason: 'approved' }),
        issue(20),
        issue(21, { reason: 'recent-issue' }),
        issue(22, { workflow: 'uncertain' }),
        issue(23, { confirmed: false })
      ])
    ]
    const all = queueGroups(sources, { kind: 'all' }, 'all', '', [], NOW)
    // One the latest read didn't confirm still shows, marked, but isn't counted.
    expect([all['needs-you'], all.waiting, all.uncertain].map(numbers)).toEqual([
      [20, 23, 21],
      [1],
      [22]
    ])
    expect(countOf(needsYouByRepository(sources, NOW), 'github.com/acme/widgets')).toBe(2)
    const issues = queueGroups(sources, { kind: 'all' }, 'issues', '', [], NOW)
    expect(Object.values(issues).flatMap(numbers)).toEqual([20, 23, 21, 22])
    const pullRequests = queueGroups(sources, { kind: 'all' }, 'pull-requests', '', [], NOW)
    expect(Object.values(pullRequests).flatMap(numbers)).toEqual([1])
  })
})

const pullRequestIn = (host: string, repository: string, number: number): PullRequestItem =>
  item(number, { host, repository, key: `${host}/${repository}#${number}` })
const repositoryScope = (repository: string) => ({ kind: 'repository', repository }) as const

describe('repository scopes, however a name is cased', () => {
  const ada = source([
    pullRequestIn('github.com', 'Acme/Widget', 1),
    pullRequestIn('ghe.example', 'acme/widget', 2)
  ])
  const lin: AttentionSource = {
    ...source([
      pullRequestIn('github.com', 'acme/widget', 3),
      pullRequestIn('github.com', 'acme/widget-2', 4)
    ]),
    account: { host: 'github.com', login: 'lin' }
  }
  const sources = [ada, lin]
  const shown = (repository: string) =>
    Object.values(queueGroups(sources, { kind: 'repository', repository }, 'all', '', [], NOW))
      .flat()
      .map((entry) => `${entry.account.login} ${entry.item.key}`)

  it('shows one repository whichever way its scope spells it, each item with its own account, never another host or name', () => {
    const widget = ['ada github.com/Acme/Widget#1', 'lin github.com/acme/widget#3']
    expect(shown('github.com/acme/widget')).toEqual(widget)
    expect(shown('github.com/Acme/Widget')).toEqual(widget)
    expect(shown('github.com/ACME/WIDGET')).toEqual(widget)
    expect(shown('ghe.example/Acme/Widget')).toEqual(['ada ghe.example/acme/widget#2'])
    expect(shown('github.com/acme/widget-2')).toEqual(['lin github.com/acme/widget-2#4'])
    expect(shown('github.com/acme/widge')).toEqual([])
  })

  it('counts a repository once, named as its first item spells it, apart from the same name on another host', () => {
    const counts = needsYouByRepository(sources, NOW)
    const named = [
      { repository: 'github.com/Acme/Widget', count: 2 },
      { repository: 'ghe.example/acme/widget', count: 1 },
      { repository: 'github.com/acme/widget-2', count: 1 }
    ]
    expect([...counts.values()]).toEqual(named)
    // Each account counted apart, then together, as the side panel does: the same counts.
    const apart = sources.map((each) => needsYouByRepository([each], NOW))
    expect(apart.map((each) => countOf(each, 'github.com/acme/widget'))).toEqual([1, 1])
    expect([...mergedCounts(apart).values()]).toEqual(named)
    expect(countOf(counts, 'github.com/acme/WIDGET')).toBe(2)
    expect(countOf(counts, 'GHE.example/Acme/Widget')).toBe(1)
    expect(countOf(counts, 'github.com/acme/gears')).toBe(0)
  })

  it('selects the same repository scope whichever way it is spelled, never another host or kind', () => {
    expect(
      sameScope(
        repositoryScope('github.com/Acme/Widget'),
        repositoryScope('github.com/acme/widget')
      )
    ).toBe(true)
    expect(
      sameScope(
        repositoryScope('github.com/acme/widget'),
        repositoryScope('ghe.example/acme/widget')
      )
    ).toBe(false)
    expect(
      sameScope(
        repositoryScope('github.com/acme/widget'),
        repositoryScope('github.com/acme/widget-2')
      )
    ).toBe(false)
    expect(sameScope({ kind: 'workspace' }, { kind: 'workspace' })).toBe(true)
    expect(sameScope({ kind: 'all' }, { kind: 'workspace' })).toBe(false)
    expect(sameScope({ kind: 'all' }, repositoryScope('github.com/acme/widget'))).toBe(false)
  })
})

describe('attentionStale', () => {
  it('reads again when either pull requests or issues were never read or not for 5 minutes', () => {
    const fresh = source([])
    const at = (syncedAt: string | null, issues: string | null) => [
      { ...fresh, syncedAt, incoming: { ...fresh.incoming, syncedAt: issues } }
    ]
    const now = Date.parse('2026-12-13T11:04:00Z')
    expect(attentionStale(at('2026-12-13T11:00:00Z', '2026-12-13T11:00:00Z'), now)).toBe(false)
    // A cache from before issues were read: pull requests fresh, issues never.
    expect(attentionStale(at('2026-12-13T11:00:00Z', null), now)).toBe(true)
    expect(attentionStale(at('2026-12-13T11:00:00Z', '2026-12-13T10:58:00Z'), now)).toBe(true)
  })
})

describe('compareAttention', () => {
  it('breaks ties of reason and time by repository, then by number as a number', () => {
    const tied = [
      item(10),
      item(9),
      item(2, { repository: 'acme/Gears', key: 'github.com/acme/Gears#2' })
    ]
    expect(
      tied.toSorted(compareAttention).map((each) => `${each.repository}#${each.number}`)
    ).toEqual(['acme/Gears#2', 'acme/widgets#9', 'acme/widgets#10'])
  })
})

const own = (repository: string, number: number, workflow: AuthoredIssue['workflow']) => ({
  account: { host: 'github.com', login: 'ada' },
  item: {
    key: `github.com/${repository}#${number}`,
    id: null,
    host: 'github.com',
    repository,
    number,
    title: `Report ${number}`,
    url: `https://github.com/${repository}/issues/${number}`,
    state: 'open' as const,
    updatedAt: `2026-12-1${number}T10:00:00Z`,
    excerpt: '',
    comments: 0,
    workflow
  }
})
const shownNumbers = (result: ReturnType<typeof authoredShown>) =>
  result.shown.map((entry) => entry.item.number)

describe('authoredShown', () => {
  const entries = [
    own('acme/widgets', 1, 'task'),
    own('acme/widgets', 2, 'uncertain'),
    own('lin/tool', 3, 'none'),
    own('acme/widgets', 4, 'none')
  ]
  it('lists every repository newest first, and says what the scope, the task filter and the search hid', () => {
    expect(shownNumbers(authoredShown(entries, { kind: 'all' }, false, '', []))).toEqual([
      4, 3, 2, 1
    ])
    const narrowed = authoredShown(entries, { kind: 'workspace' }, true, '#4', [
      'github.com/ACME/widgets'
    ])
    expect(shownNumbers(narrowed)).toEqual([4])
    // Uncertain issues are never hidden as tasks: the search hid #2.
    expect([narrowed.outOfScope, narrowed.tasks, narrowed.unmatched]).toEqual([1, 1, 1])
  })
})

const viewing = (...logins: string[]): AttentionView => ({
  status: 'ready',
  sources: logins.map((login) => ({ ...source([]), account: { host: 'github.com', login } })),
  workspaceRepositories: []
})
const kept = (result: ReturnType<typeof authoredPrivacy>) => [result.query, result.scope.kind]

describe('authoredPrivacy', () => {
  const ORDINARY = ['github.com/ada/tool']
  // A repository only Created by me listed, and the search typed for it.
  const PRIVATE = { kind: 'repository', repository: 'github.com/lin/fictional' } as const
  const before = {
    viewers: 'github.com ada\ngithub.com bob',
    query: 'fictional',
    scope: PRIVATE,
    scopeBefore: PRIVATE
  }

  it('keeps the search and a private narrowing only under the exact same verified accounts', () => {
    // Read again under the same accounts, in any order: kept while reading, and while still listed.
    expect(kept(authoredPrivacy(before, viewing('bob', 'ada'), ORDINARY, [], false))).toEqual([
      'fictional',
      'repository'
    ])
    expect(
      kept(authoredPrivacy(before, viewing('ada', 'bob'), ORDINARY, [PRIVATE.repository], true))
    ).toEqual(['fictional', 'repository'])
    expect(kept(authoredPrivacy(before, viewing('ada', 'bob'), ORDINARY, [], true))).toEqual([
      'fictional',
      'all'
    ])
  })

  it('clears them on any loss or change of account, while a refresh is still reading too', () => {
    for (const view of [
      { status: 'signed-out' } as const,
      { status: 'no-gh' } as const,
      { status: 'failed', message: 'gh failed.' } as const,
      null,
      viewing(),
      viewing('ada'),
      viewing('ada', 'bob', 'cy'),
      viewing('ada', 'cy')
    ]) {
      const result = authoredPrivacy(before, view, ORDINARY, [PRIVATE.repository], false)
      expect([...kept(result), result.scopeBefore?.kind]).toEqual(['', 'all', 'all'])
    }
    // A narrowing the other views list is no secret: it stays.
    const ordinary = {
      ...before,
      scope: { kind: 'repository', repository: ORDINARY[0] ?? '' }
    } as const
    expect(authoredPrivacy(ordinary, viewing('ada'), ORDINARY, [], false).scope).toEqual(
      ordinary.scope
    )
  })
})

const ignoring = (
  items: AttentionItem[],
  ignored: string[],
  hidden: string[] = []
): AttentionSource => ({
  ...source(items),
  visibility: {
    status: 'ready',
    ignored: ignored.map((id) => ({ id, name: 'acme/widgets#1' })),
    hidden: hidden.map((id) => ({ id, name: 'acme/widgets' }))
  }
})
const keyed = (number: number, repository: string, repositoryId: string | null) =>
  item(number, {
    key: `github.com/${repository}#${number}`,
    repository,
    id: `PR_n${number}`,
    repositoryId
  })

describe('what Attention leaves out', () => {
  it('keeps an ignored item out of lists, counts and search, whatever activity it has', () => {
    const stale = keyed(7, 'acme/widgets', 'R_widgets')
    // New activity: it would resurface after Reviewed or Snooze, not after Ignore.
    const active = { ...stale, marks: marks({ responseAt: '2026-12-13T11:00:00Z' }) }
    const sources = [ignoring([active, keyed(8, 'acme/widgets', 'R_widgets')], ['PR_n7'])]
    const groups = queueGroups(sources, { kind: 'all' }, 'all', '', [], NOW)
    expect(
      Object.values(groups)
        .flat()
        .map((entry) => entry.item.number)
    ).toEqual([8])
    expect(queueGroups(sources, { kind: 'all' }, 'all', '#7', [], NOW)['needs-you']).toEqual([])
    expect(countOf(needsYouByRepository(sources, NOW), 'github.com/acme/widgets')).toBe(1)
  })

  it('hides a repository by its id: still after a rename, not for another one that took its name', () => {
    const renamed = keyed(1, 'acme/cogs', 'R_gears')
    const reused = keyed(2, 'acme/gears', 'R_new')
    const sources = [ignoring([renamed, reused], [], ['R_gears'])]
    const shown = Object.values(queueGroups(sources, { kind: 'all' }, 'all', '', [], NOW)).flat()
    expect(shown.map((entry) => entry.item.repository)).toEqual(['acme/gears'])
    // Hidden adds no repository to the side panel, not even one counted 0.
    const counts = needsYouByRepository(sources, NOW)
    expect([...counts.values()].map((each) => each.repository)).toEqual(['github.com/acme/gears'])
  })

  it('leaves items read before ids were kept, and every item when the rules can’t be read, shown', () => {
    const legacy = item(7)
    expect(legacy.id).toBeNull()
    const sources = [ignoring([legacy], ['PR_n7'], ['R_widgets'])]
    expect(queueGroups(sources, { kind: 'all' }, 'all', '', [], NOW)['needs-you']).toHaveLength(1)
    const unreadable: AttentionSource = {
      ...source([keyed(7, 'acme/widgets', 'R_widgets')]),
      visibility: { status: 'unreadable' }
    }
    expect(
      queueGroups([unreadable], { kind: 'all' }, 'all', '', [], NOW)['needs-you']
    ).toHaveLength(1)
  })

  it('names a repository by one id only: none for two under one name, or one read without an id', () => {
    const one = source([keyed(1, 'acme/gears', 'R_gears')])
    expect(repositoryIdOf(one, 'ACME/gears')).toEqual({ id: 'R_gears', repository: 'acme/gears' })
    const two = source([keyed(1, 'acme/gears', 'R_gears'), keyed(2, 'acme/gears', 'R_new')])
    expect(repositoryIdOf(two, 'acme/gears')).toBeNull()
    expect(repositoryIdOf(source([item(1)]), 'acme/widgets')).toBeNull()
  })

  it('can’t check an item without the id a saved rule of its kind matches by', () => {
    const legacy = item(7)
    const halfRead = { ...keyed(8, 'acme/widgets', null) }
    expect(unresolvedItem(source([legacy]), legacy)).toBe(false)
    expect(unresolvedItem(ignoring([legacy], ['PR_n1']), legacy)).toBe(true)
    // An ignore rule needs only the item's own id; a hidden repository, the repository's.
    expect(unresolvedItem(ignoring([halfRead], ['PR_n1']), halfRead)).toBe(false)
    expect(unresolvedItem(ignoring([halfRead], [], ['R_gears']), halfRead)).toBe(true)
    const unreadable: AttentionSource = {
      ...source([halfRead]),
      visibility: { status: 'unreadable' }
    }
    expect(unresolvedItem(unreadable, keyed(9, 'acme/widgets', 'R_widgets'))).toBe(true)
  })

  it('says why a repository is listed from the account’s own listing, by name in any case', () => {
    const listing = {
      ...source([keyed(1, 'acme/gears', 'R_gears')]),
      incoming: {
        syncedAt: null,
        problem: null,
        ownedTotal: 1,
        owned: [
          {
            repository: 'acme/gears',
            id: 'R_gears',
            fork: false,
            archived: false,
            issuesEnabled: true,
            openIssues: 0
          }
        ],
        repositories: []
      }
    }
    expect(listedRepository(listing, 'ACME/Gears')).toMatchObject({
      repository: 'acme/gears',
      owned: true,
      tracked: false,
      pullRequests: true,
      issues: false
    })
    expect(listedRepository(listing, 'acme/widgets')).toBeUndefined()
  })
})

describe('nextIdentity', () => {
  const ada = { host: 'github.com', login: 'ada' }
  const lin = { host: 'tenant.ghe.com', login: 'lin' }
  const view = (...accounts: (typeof ada)[]): AttentionView => ({
    status: 'ready',
    sources: accounts.map((account) => ({ ...source([]), account })),
    workspaceRepositories: []
  })

  it('starts a new generation whenever the confirmed accounts change, also back to the same ones', () => {
    const first = nextIdentity({ key: 'none', generation: 0 }, view(ada))
    expect(nextIdentity(first, view(ada))).toBe(first)
    const lost = nextIdentity(first, { status: 'signed-out' })
    const back = nextIdentity(lost, view(ada))
    expect(new Set([first.generation, lost.generation, back.generation]).size).toBe(3)
    const both = nextIdentity(back, view(ada, lin))
    expect(nextIdentity(both, view(lin, ada))).toBe(both)
    expect(nextIdentity(both, view(ada)).generation).not.toBe(both.generation)
  })
})
