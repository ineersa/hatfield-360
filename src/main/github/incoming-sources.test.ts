import { describe, expect, it } from 'vitest'
import type { OwnedRepository } from '../../shared/github-attention-api'
import { issuesAnswer } from './incoming-issues'
import {
  incomingPlan,
  incomingStateOf,
  incomingView,
  type IncomingState,
  NO_INCOMING,
  repositoryRead,
  withoutPin
} from './incoming-sources'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const NOW = '2026-12-13T12:00:00Z'
const EARLIER = '2026-12-10T12:00:00Z'

const owned = (repository: string, changes: Partial<OwnedRepository> = {}): OwnedRepository => ({
  repository,
  fork: false,
  archived: false,
  issuesEnabled: true,
  openIssues: 2,
  ...changes
})

/** One repository answered as GitHub would, through the batch parser: one recent issue by someone else. */
function answered(
  name: string,
  changes: { isArchived?: boolean; hasIssuesEnabled?: boolean } = {}
): Record<string, unknown> | null {
  const json = JSON.stringify({
    data: {
      viewer: { login: 'ada' },
      r0: {
        nameWithOwner: name,
        isArchived: changes.isArchived ?? false,
        hasIssuesEnabled: changes.hasIssuesEnabled ?? true,
        viewerCanSeeIssueFields: true,
        issueFields: { pageInfo: { hasNextPage: false }, nodes: [] },
        issues: {
          totalCount: 1,
          nodes: [
            {
              number: 7,
              title: 'It breaks',
              body: 'Steps.',
              createdAt: '2026-12-12T08:00:00Z',
              author: { __typename: 'User', login: 'lin' },
              issueFieldValues: { pageInfo: { hasNextPage: false }, nodes: [] },
              comments: { totalCount: 0, nodes: [] }
            }
          ]
        }
      }
    }
  })
  return issuesAnswer(json, 1)?.repositories[0] ?? null
}

/** A state as the app saves it, read back as it is on start. */
const saved = (state: unknown): IncomingState => incomingStateOf(JSON.parse(JSON.stringify(state)))

/** A state with one repository read at EARLIER: `acme/widgets`, owned or only pinned. */
function withWidgets(owns: boolean): IncomingState {
  const entry = { repository: 'acme/widgets', owned: owns, fields: [] }
  return saved({
    ...NO_INCOMING,
    syncedAt: EARLIER,
    owned: owns ? [owned('acme/widgets')] : [],
    ownedTotal: owns ? 1 : 0,
    repositories: {
      'acme/widgets': repositoryRead({
        account: ACCOUNT,
        entry,
        before: undefined,
        read: answered('acme/widgets'),
        failed: null,
        now: EARLIER
      })
    }
  })
}

const workflows = (
  state: IncomingState,
  pins: { repository: string; field: string | null }[] = []
) => incomingView(ACCOUNT, state, pins).items.map((item) => `${item.key}:${item.confirmed}`)

describe('incomingPlan', () => {
  it('settles archived, issues-off and zero-issue repositories without asking GitHub, pinned or not', () => {
    const plan = incomingPlan({
      owned: [
        owned('ada/busy'),
        owned('ada/quiet', { openIssues: 0 }),
        owned('ada/pinned-quiet', { openIssues: 0 }),
        owned('ada/old', { archived: true }),
        owned('ada/pinned-old', { archived: true }),
        owned('ada/no-issues', { issuesEnabled: false })
      ],
      total: 6,
      previous: NO_INCOMING,
      pins: [
        { repository: 'ada/pinned-quiet', field: null },
        { repository: 'ada/pinned-old', field: null },
        { repository: 'acme/upstream', field: 'Workflow' }
      ],
      workspaceFields: new Map([['ada/busy', 'Hatfield Status']]),
      now: NOW
    })
    expect(plan.toRead).toEqual([
      { repository: 'ada/busy', owned: true, fields: ['Hatfield Status'] },
      { repository: 'acme/upstream', owned: false, fields: ['Workflow'] }
    ])
    expect(
      Object.values(plan.repositories).map(
        (each) => `${each.repository}:${each.excluded ?? (each.read === null ? 'unread' : 'zero')}`
      )
    ).toEqual(['ada/quiet:zero', 'ada/pinned-quiet:zero', 'ada/pinned-old:archived'])
  })

  it('keeps owned repositories a discovery stopping short didn’t reach as unconfirmed, and still reads pinned ones', () => {
    const previous = saved({
      ...withWidgets(true),
      repositories: {
        ...withWidgets(true).repositories,
        'acme/gears': {
          ...withWidgets(true).repositories['acme/widgets'],
          repository: 'acme/gears'
        }
      }
    })
    const plan = incomingPlan({
      owned: [owned('ada/busy')],
      total: 150,
      previous,
      pins: [{ repository: 'acme/gears', field: null }],
      workspaceFields: new Map(),
      now: NOW
    })
    expect(plan.toRead.map((each) => `${each.repository}:${each.owned}`)).toEqual([
      'ada/busy:true',
      'acme/gears:true'
    ])
    const kept = { ...previous, repositories: plan.repositories }
    expect(workflows(kept)).toEqual(['github.com/acme/widgets#7:false'])
  })
})

describe('repositoryRead', () => {
  const entry = { repository: 'acme/widgets', owned: false, fields: [] }
  const before = withWidgets(false).repositories['acme/widgets']

  it('keeps what was read before, unconfirmed, when the batch failed or the repository can’t be read', () => {
    for (const [read, failed] of [
      [null, 'GitHub could not be reached.'],
      [null, null],
      [answered('acme/renamed'), null]
    ] as const) {
      const state = repositoryRead({ account: ACCOUNT, entry, before, read, failed, now: NOW })
      expect(state.readAt).toBe(EARLIER)
      expect(state.problem).not.toBeNull()
      expect(workflows({ ...NO_INCOMING, repositories: { 'acme/widgets': state } })).toEqual([
        'github.com/acme/widgets#7:false'
      ])
    }
  })

  it('reads nothing of a repository found archived or with issues off, even pinned', () => {
    const archived = repositoryRead({
      account: ACCOUNT,
      entry,
      before,
      read: answered('acme/widgets', { isArchived: true }),
      failed: null,
      now: NOW
    })
    const view = incomingView(
      ACCOUNT,
      saved({ ...NO_INCOMING, repositories: { 'acme/widgets': archived } }),
      [{ repository: 'acme/widgets', field: null }]
    )
    expect(view.items).toEqual([])
    expect(view.overview.repositories.map((each) => [each.excluded, each.pinned])).toEqual([
      ['archived', true]
    ])
  })
})

describe('incoming state across reads and restarts', () => {
  it('keeps a failed read’s problem after a restart: nothing shown counts as confirmed', () => {
    const failed = saved({ ...withWidgets(false), problem: { kind: 'offline' } })
    expect(failed.problem).toEqual({ kind: 'offline' })
    expect(workflows(failed)).toEqual(['github.com/acme/widgets#7:false'])
    expect(workflows(withWidgets(false))).toEqual(['github.com/acme/widgets#7:true'])
  })

  it('drops a saved repository named like a credential', () => {
    const state = withWidgets(false)
    const token = `acme/ghp_${'x'.repeat(36)}`
    const tainted = saved({
      ...state,
      owned: [owned(token)],
      repositories: {
        ...state.repositories,
        [token.toLowerCase()]: { ...state.repositories['acme/widgets'], repository: token }
      }
    })
    expect(tainted.owned).toEqual([])
    expect(Object.keys(tainted.repositories)).toEqual(['acme/widgets'])
  })

  it('takes an unpinned repository’s issues off at once, but not an owned one’s', () => {
    expect(workflows(withoutPin(withWidgets(false), 'ACME/widgets'))).toEqual([])
    expect(workflows(withoutPin(withWidgets(true), 'acme/widgets'))).toEqual([
      'github.com/acme/widgets#7:true'
    ])
  })
})
