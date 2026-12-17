import { describe, expect, it } from 'vitest'
import type { AttentionSource, PullRequestItem } from './github-attention-api'
import {
  BROWSE_DEFAULTS,
  browseNarrowed,
  browseRows,
  changeBrowse,
  coverageGaps,
  type RepositoryBrowse,
  repositoryUrl,
  rowOf
} from './repository-browser'
import type { HealthEntry, HeadChecksState, RepositoryHealthSource } from './repository-health-api'
import { failingRows, inOverviewScope, overviewRows } from './repository-overview'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const ADA = { host: 'github.com', login: 'ada' }

const pullRequest = (repository: string, number: number, activityAt: string): PullRequestItem => ({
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
  checks: { state: 'none', failing: [], total: 0, partial: false, verdict: 'none' },
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: [],
  reviewsPartial: false,
  activityAt,
  marks: { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false }
})

const owned = (repository: string, fork = false, archived = false) => ({
  repository,
  id: null,
  fork,
  archived,
  issuesEnabled: true,
  openIssues: 0
})

/**
 * Ada owns Tool (mixed case), a fork, one with no checks, one running, one never read and an
 * archived one; pins acme/tool, whose short name is Tool's too; and contributes to acme/docs.
 */
const attention: AttentionSource = {
  account: ADA,
  syncedAt: '2026-12-13T11:58:00Z',
  problem: null,
  total: 1,
  items: [pullRequest('acme/docs', 4, '2026-12-13T10:00:00Z')],
  triage: {},
  incoming: {
    syncedAt: '2026-12-13T11:58:00Z',
    problem: null,
    owned: [
      owned('ada/Tool'),
      owned('ada/fork', true),
      owned('ada/bare'),
      owned('ada/busy'),
      owned('ada/new'),
      owned('ada/old', false, true)
    ],
    ownedTotal: 6,
    stopped: [],
    repositories: [
      {
        repository: 'acme/tool',
        id: null,
        owned: false,
        tracked: true,
        readAt: null,
        baselineAt: null,
        evidence: null,
        partial: false,
        problem: null,
        excluded: null
      }
    ]
  },
  visibility: { status: 'ready', ignored: [], hidden: [] }
}

const entry = (
  repository: string,
  state: HeadChecksState,
  committedAt: string,
  readAt = '2026-12-13T11:59:00Z'
): HealthEntry => ({
  repository,
  readAt,
  problem: null,
  health: {
    repository,
    archived: false,
    issuesEnabled: true,
    openPullRequests: 0,
    openIssues: 0,
    branch: {
      name: 'main',
      oid: 'c'.repeat(40),
      committedAt,
      url: `https://github.com/${repository}/commit/${'c'.repeat(40)}`,
      checks: { state, total: 1, partial: false, passed: 0, problems: [] }
    },
    release: null
  }
})

const health: RepositoryHealthSource = {
  account: ADA,
  syncedAt: '2026-12-13T11:59:00Z',
  problem: null,
  entries: [
    entry('ada/Tool', 'failing', '2026-12-12T08:00:00Z'),
    // Read long ago: its pass isn't confirmed.
    entry('ada/fork', 'passing', '2026-12-11T08:00:00Z', '2026-12-13T09:00:00Z'),
    entry('ada/bare', 'none', '2026-12-13T08:00:00Z'),
    entry('ada/busy', 'running', '2026-12-12T08:00:00Z'),
    entry('acme/tool', 'passing', '2026-12-12T08:00:00Z')
  ],
  unread: 0
}

const rows = overviewRows([attention], [health], NOW)
const names = (browse: Partial<RepositoryBrowse>): string[] =>
  browseRows(rows, { ...BROWSE_DEFAULTS, ...browse }).map((row) => row.repository)

describe('browseRows', () => {
  it('shows every repository by default, failures first, no checks never among passes', () => {
    expect(names({})).toEqual([
      'ada/Tool',
      'ada/busy',
      'ada/new',
      'acme/docs',
      'ada/bare',
      'acme/tool',
      'ada/fork',
      'ada/old'
    ])
    // The fork's pass was read too long ago: it shows, marked, but isn't a pass.
    expect(names({ health: 'passing' })).toEqual(['acme/tool'])
    expect(names({ health: 'no-checks' })).toEqual(['acme/docs', 'ada/bare'])
  })

  it('finds a repository by owner/repo or a fragment, ignoring case, identical short names apart', () => {
    expect(names({ query: '  TOOL ' })).toEqual(['ada/Tool', 'acme/tool'])
    expect(names({ query: 'Ada/tool' })).toEqual(['ada/Tool'])
    // The host only when typed first with a slash: never a fragment of it.
    expect(names({ query: 'GitHub.com/acme/' })).toEqual(['acme/docs', 'acme/tool'])
    expect(names({ query: 'github.com/ADA/t' })).toEqual(['ada/Tool'])
    expect(names({ query: 'example.com/acme/' })).toEqual([])
    expect(names({ query: 'hub' })).toEqual([])
    expect(names({ query: 'nothing-like-it' })).toEqual([])
  })

  it('filters by verdict, a read not confirmed, and kind, never by a GitHub read', () => {
    expect(names({ health: 'failing' })).toEqual(['ada/Tool'])
    expect(names({ health: 'running' })).toEqual(['ada/busy'])
    // Never read, and read too long ago, are not confirmed; archived isn't judged at all.
    expect(names({ health: 'unconfirmed' })).toEqual(['ada/new', 'ada/fork'])
    expect(names({ role: 'fork' })).toEqual(['ada/fork'])
    expect(names({ role: 'other-tracked' })).toEqual(['acme/tool'])
    expect(names({ role: 'contribution' })).toEqual(['acme/docs'])
    expect(names({ hideNoChecks: true, role: 'owned' })).toEqual([
      'ada/Tool',
      'ada/busy',
      'ada/new',
      'ada/fork',
      'ada/old'
    ])
  })

  it('counts only confirmed verdicts: stale and failed reads are Not confirmed, as the panel counts', () => {
    const later = NOW + 10 * 60_000
    const failed = (repository: string, state: HeadChecksState): HealthEntry => ({
      ...entry(repository, state, '2026-12-12T08:00:00Z', new Date(later).toISOString()),
      problem: 'GitHub could not be reached.'
    })
    // Ten minutes on, every read is stale; the running and no-checks reads failed outright. Two
    // of Ada's three open pull requests were read: the failing contribution still counts.
    const stale = overviewRows(
      [
        {
          ...attention,
          syncedAt: new Date(later - 60_000).toISOString(),
          total: 3,
          items: [
            {
              ...pullRequest('acme/docs', 4, '2026-12-13T10:00:00Z'),
              checks: {
                state: 'failing',
                failing: ['lint'],
                total: 1,
                partial: false,
                verdict: 'failing'
              }
            },
            pullRequest('acme/wiki', 5, '2026-12-13T09:00:00Z')
          ]
        }
      ],
      [
        {
          ...health,
          entries: [
            ...health.entries.filter(
              (each) => each.repository !== 'ada/busy' && each.repository !== 'ada/bare'
            ),
            failed('ada/busy', 'running'),
            failed('ada/bare', 'none')
          ]
        }
      ],
      later
    )
    const shown = (browse: Partial<RepositoryBrowse>): string[] =>
      browseRows(stale, { ...BROWSE_DEFAULTS, ...browse }).map((row) => row.repository)
    expect(shown({ health: 'failing' })).toEqual(['acme/docs'])
    expect(shown({ health: 'failing' })).toEqual(failingRows(stale).map((row) => row.repository))
    expect(shown({ health: 'running' })).toEqual([])
    expect(shown({ health: 'passing' })).toEqual([])
    expect(shown({ health: 'no-checks' })).toEqual([])
    expect(shown({ health: 'unconfirmed' })).toEqual([
      'ada/Tool',
      'ada/busy',
      'ada/new',
      'acme/wiki',
      'ada/bare',
      'acme/tool',
      'ada/fork'
    ])
    // No checks from a failed read, or from a partial read of pull requests, may have checks:
    // hiding the confirmed ones keeps them.
    expect(shown({ hideNoChecks: true })).toEqual(shown({}))
    expect(shown({})).toEqual(expect.arrayContaining(['ada/bare', 'acme/wiki']))
  })

  it('sorts by name or by latest activity, stable on ties, rows with none last', () => {
    expect(names({ sort: 'name' })).toEqual([
      'acme/docs',
      'acme/tool',
      'ada/bare',
      'ada/busy',
      'ada/fork',
      'ada/new',
      'ada/old',
      'ada/Tool'
    ])
    // HEAD's commit for owned and tracked ones; the pull request's activity for a contribution.
    expect(names({ sort: 'updated' })).toEqual([
      'acme/docs',
      'ada/bare',
      'acme/tool',
      'ada/busy',
      'ada/Tool',
      'ada/fork',
      'ada/new',
      'ada/old'
    ])
  })

  it('keeps the scope: a search never reaches a repository outside it', () => {
    const scoped = rows.filter((row) =>
      inOverviewScope(row, { kind: 'repository', repository: 'github.com/ADA/tool' }, [])
    )
    expect(
      browseRows(scoped, { ...BROWSE_DEFAULTS, query: 'tool' }).map((row) => row.repository)
    ).toEqual(['ada/Tool'])
    expect(rowOf(scoped, 'github.com/ada/tool')?.repository).toBe('ada/Tool')
    expect(rowOf(scoped, 'github.com/acme/tool')).toBeNull()
    expect(rowOf(scoped, null)).toBeNull()
  })

  it('never shows only No checks while hiding them', () => {
    const hiding = changeBrowse(BROWSE_DEFAULTS, { hideNoChecks: true })
    expect(changeBrowse(hiding, { health: 'no-checks' })).toMatchObject({
      health: 'no-checks',
      hideNoChecks: false
    })
    const only = changeBrowse(BROWSE_DEFAULTS, { health: 'no-checks' })
    expect(changeBrowse(only, { hideNoChecks: true })).toMatchObject({
      health: 'any',
      hideNoChecks: true
    })
    expect(changeBrowse(hiding, { health: 'failing', query: 'x' })).toEqual({
      ...BROWSE_DEFAULTS,
      health: 'failing',
      hideNoChecks: true,
      query: 'x'
    })
  })

  it('says when anything narrows the table; the order alone doesn’t', () => {
    expect(browseNarrowed(BROWSE_DEFAULTS)).toBe(false)
    expect(browseNarrowed({ ...BROWSE_DEFAULTS, sort: 'name', query: '  ' })).toBe(false)
    expect(browseNarrowed({ ...BROWSE_DEFAULTS, hideNoChecks: true })).toBe(true)
    expect(browseNarrowed({ ...BROWSE_DEFAULTS, query: 'a' })).toBe(true)
  })
})

describe('repositoryUrl', () => {
  it('links only a plain host and owner/repo', () => {
    expect(repositoryUrl({ account: ADA, repository: 'ada/Tool' })).toBe(
      'https://github.com/ada/Tool'
    )
    expect(
      repositoryUrl({ account: { host: 'Acme.GHE.com', login: 'ada' }, repository: 'a/b' })
    ).toBe('https://acme.ghe.com/a/b')
    for (const [host, repository] of [
      ['github.com', '../evil'],
      ['github.com', 'ada/..'],
      ['github.com', 'ada/tool?x=1'],
      ['github.com', 'ada/tool/issues'],
      ['evil.com/x', 'ada/tool'],
      ['github.com:8443', 'ada/tool'],
      ['localhost', 'ada/tool']
    ] as const)
      expect(repositoryUrl({ account: { host, login: 'ada' }, repository })).toBeNull()
  })
})

describe('coverageGaps', () => {
  it('has none when every listing and read is there', () => {
    expect(coverageGaps([attention], [], [health], NOW)).toEqual([])
  })

  it('names each gap: unread and failed listings and reads, caps, partial reads, failed repositories', () => {
    const lin = { host: 'github.com', login: 'lin' }
    const gaps = coverageGaps(
      [
        {
          ...attention,
          syncedAt: null,
          problem: { kind: 'offline' },
          total: 3,
          incoming: { ...attention.incoming, syncedAt: null, ownedTotal: 9 }
        }
      ],
      [lin],
      [
        {
          ...health,
          unread: 2,
          // A repository's own read failed though the account's latest refresh didn't.
          entries: [{ ...entry('ada/Tool', 'failing', '2026-12-12T08:00:00Z'), problem: 'x' }]
        }
      ],
      NOW
    )
    expect(gaps.map((gap) => `${gap.account.login} ${gap.kind}`)).toEqual([
      'lin account-not-read',
      'ada listing-not-read',
      'ada owned-capped',
      'ada pull-requests-not-read',
      // Failed, the pull requests' read confirms nothing: no partial note beside it.
      'ada pull-requests-failed',
      'ada branches-not-read',
      'ada repositories-failed'
    ])
    expect(gaps).toContainEqual({ account: ADA, kind: 'owned-capped', listed: 6, total: 9 })
    expect(gaps).toContainEqual({ account: ADA, kind: 'repositories-failed', count: 1 })
    expect(
      coverageGaps(
        [{ ...attention, incoming: { ...attention.incoming, problem: { kind: 'rate-limited' } } }],
        [],
        [{ ...health, problem: { kind: 'rate-limited' } }],
        NOW
      ).map((gap) => gap.kind)
    ).toEqual(['listing-failed', 'branches-failed'])
  })

  it('keeps a failing pull request counted only after a recent partial read that worked', () => {
    const partial = { ...attention, total: 3 }
    const gap = { account: ADA, kind: 'pull-requests-partial', read: 1, total: 3 }
    expect(coverageGaps([partial], [], [health], NOW)).toEqual([
      { ...gap, failuresConfirmed: true }
    ])
    expect(coverageGaps([partial], [], [health], NOW + 10 * 60_000)).toEqual([
      { ...gap, failuresConfirmed: false }
    ])
  })
})
