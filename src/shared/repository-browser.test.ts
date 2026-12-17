import { describe, expect, it } from 'vitest'
import type { AttentionSource, PullRequestItem } from './github-attention-api'
import {
  BROWSE_DEFAULTS,
  browseNarrowed,
  browseRows,
  type RepositoryBrowse,
  repositoryUrl,
  rowOf
} from './repository-browser'
import type { HealthEntry, HeadChecksState, RepositoryHealthSource } from './repository-health-api'
import { inOverviewScope, overviewRows } from './repository-overview'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const ADA = { host: 'github.com', login: 'ada' }

const pullRequest = (repository: string, number: number, activityAt: string): PullRequestItem => ({
  key: `github.com/${repository}#${number}`,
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
    repositories: [
      {
        repository: 'acme/tool',
        owned: false,
        pinned: true,
        pinnedField: null,
        readAt: null,
        baselineAt: null,
        evidence: null,
        partial: false,
        problem: null,
        excluded: null
      }
    ]
  }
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
    expect(names({ health: 'passing' })).toEqual(['acme/tool', 'ada/fork'])
    expect(names({ health: 'no-checks' })).toEqual(['acme/docs', 'ada/bare'])
  })

  it('finds a repository by owner/repo or a fragment, ignoring case, identical short names apart', () => {
    expect(names({ query: '  TOOL ' })).toEqual(['ada/Tool', 'acme/tool'])
    expect(names({ query: 'Ada/tool' })).toEqual(['ada/Tool'])
    expect(names({ query: 'github.com/acme/' })).toEqual(['acme/docs', 'acme/tool'])
    expect(names({ query: 'nothing-like-it' })).toEqual([])
  })

  it('filters by verdict, a read not confirmed, and kind, never by a GitHub read', () => {
    expect(names({ health: 'failing' })).toEqual(['ada/Tool'])
    expect(names({ health: 'running' })).toEqual(['ada/busy'])
    // Never read, and read too long ago, are not confirmed; archived isn't judged at all.
    expect(names({ health: 'unconfirmed' })).toEqual(['ada/new', 'ada/fork'])
    expect(names({ role: 'fork' })).toEqual(['ada/fork'])
    expect(names({ role: 'pinned' })).toEqual(['acme/tool'])
    expect(names({ role: 'contribution' })).toEqual(['acme/docs'])
    expect(names({ hideNoChecks: true, role: 'owned' })).toEqual([
      'ada/Tool',
      'ada/busy',
      'ada/new',
      'ada/fork',
      'ada/old'
    ])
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
    // HEAD's commit for owned and pinned ones; the pull request's activity for a contribution.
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
