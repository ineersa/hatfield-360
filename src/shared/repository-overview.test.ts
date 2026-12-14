import { describe, expect, it } from 'vitest'
import type {
  AttentionChecks,
  AttentionSource,
  IncomingRepository,
  PullRequestItem
} from './github-attention-api'
import type { HealthEntry, HeadChecksState, RepositoryHealthSource } from './repository-health-api'
import {
  failingRows,
  inOverviewScope,
  overviewRows,
  pullRequestVerdict,
  recentReleases
} from './repository-overview'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const ADA = { host: 'github.com', login: 'ada' }

const checks = (changes: Partial<AttentionChecks> = {}): AttentionChecks => ({
  state: 'passing',
  failing: [],
  total: 2,
  partial: false,
  passed: 2,
  cancelled: false,
  ...changes
})

const pullRequest = (
  repository: string,
  number: number,
  prChecks: AttentionChecks
): PullRequestItem => ({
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
  checks: prChecks,
  mergeable: 'clean',
  approvedBy: [],
  changesRequestedBy: [],
  reviewsPartial: false,
  activityAt: '2026-12-12T09:00:00Z',
  marks: { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false }
})

const pinned = (repository: string, excluded: IncomingRepository['excluded'] = null) => ({
  repository,
  owned: false,
  pinned: true,
  pinnedField: null,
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
    pullRequest('acme/widgets', 7, checks({ state: 'failing', failing: ['lint'] })),
    pullRequest('ada/tool', 3, checks())
  ],
  triage: {},
  incoming: {
    syncedAt: '2026-12-13T11:58:00Z',
    problem: null,
    owned: [
      { repository: 'ada/tool', fork: false, archived: false, issuesEnabled: true, openIssues: 1 },
      { repository: 'ada/old', fork: false, archived: true, issuesEnabled: true, openIssues: 0 },
      { repository: 'ada/quiet', fork: true, archived: false, issuesEnabled: false, openIssues: 0 }
    ],
    ownedTotal: 3,
    repositories: [pinned('acme/gears'), pinned('acme/legacy', 'archived')]
  }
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
  it('lists each repository once, owned ones by HEAD even with your pull requests in them, archived last', () => {
    const rows = overviewRows([attention], [health()], NOW)
    expect(summary(rows)).toEqual([
      'acme/widgets:contribution:failing:true',
      'ada/tool:owned:failing:true',
      'acme/gears:pinned:unread:false',
      'ada/quiet:owned:passing:true',
      'acme/legacy:pinned:archived:true',
      'ada/old:owned:archived:true'
    ])
    const tool = rows.find((row) => row.repository === 'ada/tool')
    // Its pull request passes; the default branch is what the row is judged on.
    expect(tool?.pullRequests.map((each) => each.number)).toEqual([3])
    const quiet = rows.find((row) => row.repository === 'ada/quiet')
    expect([quiet?.issuesEnabled, quiet?.fork]).toEqual([false, true])
    expect(rows.find((row) => row.repository === 'ada/old')?.entry).toBeNull()
  })

  it('shows no health read for another account', () => {
    const rows = overviewRows([attention], [health({ account: { ...ADA, login: 'lin' } })], NOW)
    expect(
      rows.filter((row) => row.role !== 'contribution' && !row.archived).map((row) => row.verdict)
    ).toEqual(['unread', 'unread', 'unread'])
  })

  it('doesn’t count a verdict an earlier, failed or stale read gave', () => {
    const counted = (sources: RepositoryHealthSource[], source = attention) =>
      failingRows(overviewRows([source], sources, NOW)).map((row) => row.repository)
    expect(counted([health()])).toEqual(['acme/widgets', 'ada/tool'])
    expect(counted([health({ syncedAt: '2026-12-13T11:00:00Z' })])).toEqual(['acme/widgets'])
    expect(counted([health({ problem: { kind: 'offline' } })])).toEqual(['acme/widgets'])
    const kept = { ...entry('ada/tool', 'failing'), problem: 'GitHub could not be reached.' }
    expect(counted([health({ entries: [kept] })])).toEqual(['acme/widgets'])
    expect(counted([health()], { ...attention, problem: { kind: 'rate-limited' } })).toEqual([
      'ada/tool'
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

  it('lists the latest stable release of owned and pinned repositories of the last 30 days', () => {
    const rows = overviewRows([attention], [health()], NOW)
    expect(recentReleases(rows, NOW).map((each) => each.row.repository)).toEqual(['ada/quiet'])
  })
})

describe('pullRequestVerdict', () => {
  it('names a failure, cancellation or pass only on evidence read', () => {
    expect(pullRequestVerdict(checks({ state: 'failing', failing: ['lint'] }))).toBe('failing')
    expect(pullRequestVerdict(checks({ state: 'failing', cancelled: true }))).toBe('cancelled')
    expect(pullRequestVerdict(checks({ state: 'failing' }))).toBe('unknown')
    expect(pullRequestVerdict(checks({ passed: 0 }))).toBe('skipped')
    expect(pullRequestVerdict(checks({ passed: 0, partial: true }))).toBe('unknown')
    expect(pullRequestVerdict(checks({ state: 'none', total: 0, passed: 0 }))).toBe('none')
  })
})
