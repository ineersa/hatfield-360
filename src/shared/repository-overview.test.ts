import { describe, expect, it } from 'vitest'
import type {
  AttentionChecks,
  AttentionSource,
  IncomingRepository,
  PullRequestItem
} from './github-attention-api'
import type { HealthEntry, HeadChecksState, RepositoryHealthSource } from './repository-health-api'
import { countOf, listedRepositories, scopeCount } from './github-attention'
import {
  confirmedView,
  failingByRepository,
  failingRows,
  inOverviewScope,
  overviewAccounts,
  overviewReads,
  overviewRows,
  recentReleases
} from './repository-overview'
import { issuesState } from './tracked-repositories'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const ADA = { host: 'github.com', login: 'ada' }

const checks = (changes: Partial<AttentionChecks> = {}): AttentionChecks => ({
  state: 'passing',
  failing: [],
  total: 2,
  partial: false,
  verdict: 'passing',
  ...changes
})

const pullRequest = (
  repository: string,
  number: number,
  prChecks: AttentionChecks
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
  reason: 'awaiting-review',
  quote: null,
  responses: [],
  responsesPartial: false,
  checks: prChecks,
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: [],
  reviewsPartial: false,
  activityAt: '2026-12-12T09:00:00Z',
  marks: { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false }
})

const trackedRepository = (
  repository: string,
  excluded: IncomingRepository['excluded'] = null
) => ({
  repository,
  id: null,
  owned: false,
  tracked: true,
  readAt: null,
  baselineAt: null,
  evidence: null,
  partial: false,
  problem: null,
  excluded
})

/** Ada owns a tool, an archived and an issues-off repository, pins two, and contributes to widgets. */
const attention: AttentionSource = {
  account: ADA,
  syncedAt: '2026-12-13T11:58:00Z',
  problem: null,
  total: 2,
  items: [
    pullRequest(
      'acme/widgets',
      7,
      checks({ state: 'failing', failing: ['lint'], verdict: 'failing' })
    ),
    pullRequest('ada/tool', 3, checks())
  ],
  triage: {},
  incoming: {
    syncedAt: '2026-12-13T11:58:00Z',
    problem: null,
    owned: [
      {
        repository: 'ada/tool',
        id: null,
        fork: false,
        archived: false,
        issuesEnabled: true,
        openIssues: 1
      },
      {
        repository: 'ada/old',
        id: null,
        fork: false,
        archived: true,
        issuesEnabled: true,
        openIssues: 0
      },
      {
        repository: 'ada/quiet',
        id: null,
        fork: true,
        archived: false,
        issuesEnabled: false,
        openIssues: 0
      }
    ],
    ownedTotal: 3,
    stopped: [],
    repositories: [trackedRepository('acme/gears'), trackedRepository('acme/legacy', 'archived')]
  },
  visibility: { status: 'ready', ignored: [], hidden: [] }
}

const entry = (
  repository: string,
  state: HeadChecksState,
  release: string | null = null
): HealthEntry => ({
  repository,
  readAt: '2026-12-13T11:59:00Z',
  problem: null,
  health: {
    repository,
    archived: false,
    issuesEnabled: true,
    openPullRequests: 1,
    openIssues: 0,
    branch: {
      name: 'main',
      oid: 'c'.repeat(40),
      committedAt: '2026-12-12T08:00:00Z',
      url: `https://github.com/${repository}/commit/${'c'.repeat(40)}`,
      checks: { state, total: 1, partial: false, passed: state === 'passing' ? 1 : 0, problems: [] }
    },
    release:
      release === null ? null : { tag: 'v1.0.0', name: 'v1.0.0', publishedAt: release, url: null }
  }
})

const health = (changes: Partial<RepositoryHealthSource> = {}): RepositoryHealthSource => ({
  account: ADA,
  syncedAt: '2026-12-13T11:59:00Z',
  problem: null,
  entries: [
    entry('ada/tool', 'failing', '2026-10-01T00:00:00Z'),
    (() => {
      const quiet = entry('ada/quiet', 'passing', '2026-12-10T00:00:00Z')
      return quiet.health === null
        ? quiet
        : { ...quiet, health: { ...quiet.health, issuesEnabled: false } }
    })(),
    { repository: 'acme/gears', readAt: null, health: null, problem: null }
  ],
  unread: 0,
  ...changes
})

const summary = (rows: ReturnType<typeof overviewRows>) =>
  rows.map((row) => `${row.repository}:${row.role}:${row.verdict}:${row.confirmed}`)

describe('overviewRows', () => {
  it('lists no row of its own for a repository stopped: your pull requests there still make a contribution', () => {
    const stopped = {
      ...attention,
      incoming: { ...attention.incoming, stopped: ['Ada/Tool', 'ada/quiet'] }
    }
    const rows = overviewRows([stopped], [health()], NOW)
    expect(rows.find((row) => row.repository === 'ada/tool')?.role).toBe('contribution')
    expect(rows.some((row) => row.repository === 'ada/quiet')).toBe(false)
  })

  it('keeps an owned repository a discovery stopping short didn’t list, read before, as owned', () => {
    const kept = {
      ...attention,
      incoming: {
        ...attention.incoming,
        ownedTotal: 150,
        repositories: [
          ...attention.incoming.repositories,
          {
            ...trackedRepository('ada/older'),
            owned: true,
            tracked: false,
            readAt: '2026-12-12T08:00:00Z'
          }
        ]
      }
    }
    const row = overviewRows([kept], [health()], NOW).find(
      (each) => each.repository === 'ada/older'
    )
    // Whether it is a fork isn't known: never said either way.
    expect(row).toMatchObject({ role: 'owned', fork: null, issuesEnabled: true, verdict: 'unread' })
    // Stopped, it has no row of its own.
    const stopped = { ...kept, incoming: { ...kept.incoming, stopped: ['ada/older'] } }
    expect(
      overviewRows([stopped], [health()], NOW).some((each) => each.repository === 'ada/older')
    ).toBe(false)
  })

  it('never says a tracked repository has issues on before a read says so', () => {
    const { incoming } = attention
    expect(issuesState(incoming, 'acme/gears')).toBe('unknown')
    expect(issuesState(incoming, 'ada/tool')).toBe('on')
    expect(issuesState(incoming, 'ada/quiet')).toBe('off')
    expect(issuesState(incoming, 'acme/legacy')).toBe('archived')
    const read = {
      ...incoming,
      repositories: [{ ...trackedRepository('acme/gears'), readAt: '2026-12-12T08:00:00Z' }]
    }
    expect(issuesState(read, 'acme/gears')).toBe('on')
  })

  it('lists each repository once, owned ones by HEAD even with your pull requests in them, archived last', () => {
    const rows = overviewRows([attention], [health()], NOW)
    expect(summary(rows)).toEqual([
      'acme/widgets:contribution:failing:true',
      'ada/tool:owned:failing:true',
      'acme/gears:tracked:unread:false',
      'ada/quiet:owned:passing:true',
      'acme/legacy:tracked:archived:true',
      'ada/old:owned:archived:true'
    ])
    const tool = rows.find((row) => row.repository === 'ada/tool')
    // Its pull request passes; the default branch is what the row is judged on.
    expect(tool?.pullRequests.map((each) => each.number)).toEqual([3])
    const quiet = rows.find((row) => row.repository === 'ada/quiet')
    expect([quiet?.issuesEnabled, quiet?.fork]).toEqual([false, true])
    expect(rows.find((row) => row.repository === 'ada/old')?.entry).toBeNull()
  })

  it('shows nothing of an account gh no longer confirms, nor before the default branches answer', () => {
    // gh switched from ada to lin: ada's queue is still shown by Attention, not here.
    const lin = health({ account: { ...ADA, login: 'lin' } })
    expect(overviewRows([attention], [lin], NOW)).toEqual([])
    expect(overviewAccounts([attention], [lin]).unmatched).toEqual([{ ...ADA, login: 'lin' }])
    expect(overviewRows([attention], [], NOW)).toEqual([])
  })

  it('doesn’t count a verdict an earlier, failed or stale read gave', () => {
    const counted = (sources: RepositoryHealthSource[], source = attention) =>
      failingRows(overviewRows([source], sources, NOW)).map((row) => row.repository)
    expect(counted([health()])).toEqual(['acme/widgets', 'ada/tool'])
    // Read long ago, past the limit since: the account's latest refresh doesn't make it current.
    const old = { ...entry('ada/tool', 'failing'), readAt: '2026-12-13T09:00:00Z' }
    expect(counted([health({ entries: [old] })])).toEqual(['acme/widgets'])
    const kept = { ...entry('ada/tool', 'failing'), problem: 'GitHub could not be reached.' }
    expect(counted([health({ entries: [kept] })])).toEqual(['acme/widgets'])
    expect(counted([health()], { ...attention, problem: { kind: 'rate-limited' } })).toEqual([
      'ada/tool'
    ])
  })

  it('confirms a contribution passing only when every pull request was read', () => {
    const partial = {
      ...attention,
      total: 4,
      items: [...attention.items, pullRequest('acme/docs', 9, checks())]
    }
    const rows = overviewRows([partial], [health()], NOW)
    expect(summary(rows.filter((row) => row.role === 'contribution'))).toEqual([
      'acme/widgets:contribution:failing:true',
      'acme/docs:contribution:passing:false'
    ])
  })

  it('scopes to a repository Attention has nothing from, or the workspace', () => {
    const rows = overviewRows([attention], [health()], NOW)
    const inScope = (scope: Parameters<typeof inOverviewScope>[1]) =>
      rows
        .filter((row) => inOverviewScope(row, scope, ['github.com/ADA/tool']))
        .map((row) => row.repository)
    expect(inScope({ kind: 'repository', repository: 'github.com/ada/quiet' })).toEqual([
      'ada/quiet'
    ])
    expect(inScope({ kind: 'workspace' })).toEqual(['ada/tool'])
  })

  it('lists the latest stable release of owned and tracked repositories of the last 30 days', () => {
    const rows = overviewRows([attention], [health()], NOW)
    expect(
      recentReleases(rows, NOW).map((each) => `${each.row.repository}:${each.confirmed}`)
    ).toEqual(['ada/quiet:true'])
  })
})

const pick = (repository: string) => ({ kind: 'repository', repository }) as const

describe('failing repositories, as the side panel counts them', () => {
  const failingChecks = checks({ state: 'failing', failing: ['lint', 'test'], verdict: 'failing' })
  // Lin contributes to Ada's tool and to widgets, failing, and has a reply on docs that passes.
  const lin: AttentionSource = {
    ...attention,
    account: { host: 'github.com', login: 'lin' },
    total: 4,
    items: [
      pullRequest('ADA/Tool', 1, failingChecks),
      pullRequest('acme/widgets', 2, failingChecks),
      pullRequest('acme/widgets', 4, failingChecks),
      { ...pullRequest('acme/docs', 5, checks()), reason: 'new-reply' }
    ],
    incoming: { ...attention.incoming, owned: [], ownedTotal: 0, repositories: [] }
  }
  // The same short name on another host is another repository.
  const enterprise: AttentionSource = {
    ...lin,
    account: { host: 'ghe.example', login: 'ada' },
    total: 1,
    items: [{ ...pullRequest('ada/tool', 6, failingChecks), host: 'ghe.example' }]
  }
  const sources = [attention, lin, enterprise]
  const reads = sources.map((each) =>
    health({ account: each.account, entries: each === attention ? health().entries : [] })
  )
  const counts = failingByRepository(overviewRows(sources, reads, NOW))
  const workspace = ['github.com/ACME/Widgets', 'github.com/acme/docs']

  it('counts a failing repository once, however many jobs, pull requests or accounts fail', () => {
    expect(countOf(counts, 'github.com/ada/tool')).toBe(1)
    expect(countOf(counts, 'github.com/acme/widgets')).toBe(1)
    expect(countOf(counts, 'ghe.example/ada/tool')).toBe(1)
    // A reply waiting on a passing contribution, an unread, passing or archived branch: not failing.
    for (const quiet of ['acme/docs', 'acme/gears', 'ada/quiet', 'acme/legacy', 'ada/old'])
      expect(countOf(counts, `github.com/${quiet}`)).toBe(0)
    expect(scopeCount(counts, { kind: 'all' }, workspace)).toBe(3)
    expect(scopeCount(counts, { kind: 'workspace' }, workspace)).toBe(1)
    expect(
      scopeCount(counts, { kind: 'repository', repository: 'github.com/Ada/TOOL' }, workspace)
    ).toBe(1)
    expect(
      scopeCount(counts, { kind: 'repository', repository: 'github.com/ada/quiet' }, workspace)
    ).toBe(0)
  })

  it('lists failing repositories, each once, or every one when browsing, and the one picked apart', () => {
    const names = overviewRows(sources, reads, NOW).map((row) => row.key)
    const failing = ['github.com/acme/widgets', 'ghe.example/ada/tool', 'github.com/ada/tool']
    expect(listedRepositories(names, counts, { kind: 'all' }, false)).toEqual({
      listed: failing,
      picked: null
    })
    // Picked while quiet, it lists apart, named as the overview names it; never under the failures.
    expect(listedRepositories(names, counts, pick('github.com/ADA/quiet'), false)).toEqual({
      listed: failing,
      picked: 'github.com/ada/quiet'
    })
    // Picked while failing, or while browsing, it is listed once, among the others.
    expect(listedRepositories(names, counts, pick('github.com/ADA/TOOL'), false).picked).toBeNull()
    // Picked where nothing shows it, as from an account gh no longer confirms: not named.
    expect(listedRepositories(names, counts, pick('github.com/ada/gone'), false).picked).toBeNull()
    expect(listedRepositories(names, counts, pick('github.com/ada/quiet'), true)).toEqual({
      listed: [
        ...failing,
        'github.com/acme/gears',
        'github.com/acme/docs',
        'github.com/ada/quiet',
        'github.com/acme/legacy',
        'github.com/ada/old'
      ],
      picked: null
    })
  })

  it('counts no stale, failed or unread verdict, nor one of an account gh no longer confirms', () => {
    const old = { ...entry('ada/tool', 'failing'), readAt: '2026-12-13T09:00:00Z' }
    const stale = failingByRepository(overviewRows([attention], [health({ entries: [old] })], NOW))
    expect(countOf(stale, 'github.com/ada/tool')).toBe(0)
    expect(scopeCount(stale, { kind: 'all' }, [])).toBe(1)
    const failedRead = failingByRepository(
      overviewRows([{ ...attention, problem: { kind: 'rate-limited' } }], [health()], NOW)
    )
    expect(countOf(failedRead, 'github.com/acme/widgets')).toBe(0)
    // gh switched to lin: nothing of ada's is counted or listed.
    const switched = failingByRepository(
      overviewRows([attention], [health({ account: lin.account })], NOW)
    )
    expect([...switched.values()]).toEqual([])
  })
})

const queue = (...logins: [string, string][]) => ({
  status: 'ready' as const,
  workspaceRepositories: [],
  sources: logins.map(([host, login]) => ({ ...attention, account: { host, login } }))
})
const kept = (result: ReturnType<typeof confirmedView>) =>
  result?.status === 'ready'
    ? result.sources.map(({ account }) => `${account.host} ${account.login}`)
    : (result?.status ?? null)

describe('confirmedView', () => {
  it('drops what gh no longer confirms: another account, a host gone, a sign-out', () => {
    const lin = health({ account: { ...ADA, login: 'lin' } })
    // gh switched from ada to lin: nothing of ada stays, lin's queue is read next.
    expect(
      kept(confirmedView(queue(['github.com', 'ada']), { status: 'ready', sources: [lin] }))
    ).toEqual([])
    const both = queue(['github.com', 'ada'], ['acme.ghe.com', 'ada'])
    expect(kept(confirmedView(both, { status: 'ready', sources: [health()] }))).toEqual([
      'github.com ada'
    ])
    expect(kept(confirmedView(both, { status: 'signed-out' }))).toBe('signed-out')
    expect(kept(confirmedView(both, { status: 'no-gh' }))).toBe('no-gh')
  })

  it('keeps the queue when gh confirms it, or when the read failed and confirms nothing', () => {
    expect(
      confirmedView(queue(['github.com', 'ada']), { status: 'ready', sources: [health()] })
    ).toBeNull()
    expect(
      confirmedView(queue(['github.com', 'ada']), { status: 'failed', message: 'x' })
    ).toBeNull()
    expect(confirmedView({ status: 'signed-out' }, { status: 'signed-out' })).toBeNull()
  })
})

describe('overviewReads', () => {
  it('asks for default branches never read or stale, within the limit, and for stale or missing pull requests', () => {
    const old = { ...entry('ada/quiet', 'passing'), readAt: '2026-12-13T09:00:00Z' }
    const source = health({
      entries: [entry('ada/tool', 'failing'), old, ...health().entries.slice(2)]
    })
    expect(overviewReads([attention], [source], NOW)).toEqual({
      pullRequests: false,
      branches: ['github.com/ada/quiet', 'github.com/acme/gears']
    })
    const past = health({
      entries: Array.from({ length: 101 }, (_, index) => entry(`ada/r${index}`, 'passing')).map(
        (each, index) => (index === 100 ? { ...each, readAt: null } : each)
      )
    })
    expect(overviewReads([attention], [past], NOW).branches).toEqual([])
    const stale = { ...attention, syncedAt: '2026-12-13T11:00:00Z' }
    expect(overviewReads([stale], [health()], NOW).pullRequests).toBe(true)
    const lin = health({ account: { ...ADA, login: 'lin' }, entries: [] })
    expect(overviewReads([attention], [lin], NOW)).toEqual({ pullRequests: true, branches: [] })
  })
})
