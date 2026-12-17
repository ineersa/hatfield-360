import { describe, expect, it } from 'vitest'
import type { OwnedRepository } from '../../shared/github-attention-api'
import { issuesAnswer } from './incoming-issues'
import {
  classification,
  incomingPlan,
  incomingStateOf,
  incomingView,
  type IncomingState,
  NO_INCOMING,
  ownedKnown,
  repositoryRead,
  withoutRepository
} from './incoming-sources'
import { NO_TRACKING, type Tracking } from './repository-tracking'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const NOW = '2026-12-13T12:00:00Z'
const EARLIER = '2026-12-10T12:00:00Z'

const owned = (repository: string, changes: Partial<OwnedRepository> = {}): OwnedRepository => ({
  repository,
  id: null,
  fork: false,
  archived: false,
  issuesEnabled: true,
  openIssues: 2,
  ...changes
})

/** One repository answered as GitHub would, through the batch parser: one recent issue by someone else. */
function answered(
  name: string,
  changes: { isArchived?: boolean; hasIssuesEnabled?: boolean; id?: string } = {}
): Record<string, unknown> | null {
  const json = JSON.stringify({
    data: {
      viewer: { login: 'ada' },
      r0: {
        ...(changes.id === undefined ? {} : { id: changes.id }),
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

/** A state with one repository read at EARLIER: `acme/widgets`, owned or only tracked. */
function withWidgets(owns: boolean): IncomingState {
  const entry = { repository: 'acme/widgets', owned: owns, fields: [], fieldsProblem: null }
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

/** Tracking `acme/widgets` besides what is owned, as the user chose. */
const WIDGETS: Tracking = { tracked: ['acme/widgets'], stopped: [] }

const workflows = (state: IncomingState, tracking: Tracking = WIDGETS) =>
  incomingView(ACCOUNT, state, tracking).items.map((item) => `${item.key}:${item.confirmed}`)

/** Workspace settings name `Hatfield Status` for ada/busy; Tasks has `Workflow` for acme/upstream. */
const classify = (repository: string) =>
  classification(
    repository,
    new Map([['ada/busy', ['Hatfield Status']]]),
    new Map([['acme/upstream', 'Workflow']])
  )

describe('incomingPlan', () => {
  it('settles archived, issues-off and zero-issue repositories without asking GitHub, tracked or not', () => {
    const plan = incomingPlan({
      owned: [
        owned('ada/busy'),
        owned('ada/quiet', { openIssues: 0 }),
        owned('ada/tracked-quiet', { openIssues: 0 }),
        owned('ada/old', { archived: true }),
        owned('ada/tracked-old', { archived: true }),
        owned('ada/no-issues', { issuesEnabled: false })
      ],
      total: 6,
      previous: NO_INCOMING,
      tracking: {
        tracked: ['ada/tracked-quiet', 'ada/tracked-old', 'acme/upstream'],
        stopped: []
      },
      classify,
      now: NOW
    })
    expect(plan.toRead).toEqual([
      { repository: 'ada/busy', owned: true, fields: ['Hatfield Status'], fieldsProblem: null },
      { repository: 'acme/upstream', owned: false, fields: ['Workflow'], fieldsProblem: null }
    ])
    expect(
      Object.values(plan.repositories).map(
        (each) => `${each.repository}:${each.excluded ?? (each.read === null ? 'unread' : 'zero')}`
      )
    ).toEqual(['ada/quiet:zero', 'ada/tracked-quiet:zero', 'ada/tracked-old:archived'])
  })

  it('reads and keeps nothing of a repository stopped, owned or tracked, whatever discovery finds', () => {
    const previous = saved({
      ...withWidgets(true),
      owned: [owned('acme/widgets'), owned('ada/busy')],
      ownedTotal: 2
    })
    const plan = incomingPlan({
      owned: [owned('ACME/widgets'), owned('ada/busy'), owned('ada/quiet', { openIssues: 0 })],
      total: 150,
      previous,
      tracking: {
        tracked: ['acme/upstream'],
        stopped: ['acme/Widgets', 'ada/quiet', 'Acme/Upstream']
      },
      classify,
      now: NOW
    })
    expect(plan.toRead.map((each) => each.repository)).toEqual(['ada/busy'])
    expect(Object.keys(plan.repositories)).toEqual([])
  })

  it('keeps owned repositories a discovery stopping short didn’t reach as unconfirmed, and still reads tracked ones', () => {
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
      tracking: { tracked: ['acme/gears'], stopped: [] },
      classify,
      now: NOW
    })
    expect(plan.toRead.map((each) => `${each.repository}:${each.owned}`)).toEqual([
      'ada/busy:true',
      'acme/gears:true'
    ])
    const kept = { ...previous, repositories: plan.repositories }
    expect(workflows(kept, NO_TRACKING)).toEqual(['github.com/acme/widgets#7:false'])
  })
})

describe('classification', () => {
  const workspace = new Map([
    ['acme/one', ['Workflow']],
    ['acme/two', ['Workflow', 'Hatfield Status']]
  ])
  const projects = new Map([
    ['acme/one', 'Stage'],
    ['acme/three', 'Stage']
  ])

  it('prefers the workspace’s field, else the one added to Tasks, else none', () => {
    expect(classification('Acme/One', workspace, projects)).toEqual({
      fields: ['Workflow'],
      fieldsProblem: null
    })
    expect(classification('acme/three', workspace, projects)).toEqual({
      fields: ['Stage'],
      fieldsProblem: null
    })
    expect(classification('acme/four', workspace, projects)).toEqual({
      fields: [],
      fieldsProblem: null
    })
  })

  it('never picks one of conflicting settings, nor takes unreadable Tasks projects for none', () => {
    expect(classification('acme/two', workspace, projects).fieldsProblem).toBe(
      'Workspace projects name different workflow fields for it.'
    )
    expect(classification('acme/four', workspace, null)).toEqual({
      fields: [],
      fieldsProblem: 'Projects added to Tasks couldn’t be read, so its workflow field isn’t known.'
    })
    // The workspace's settings still say, whatever Tasks can't.
    expect(classification('acme/one', workspace, null).fields).toEqual(['Workflow'])
  })
})

describe('repositoryRead', () => {
  const entry = { repository: 'acme/widgets', owned: false, fields: [], fieldsProblem: null }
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

  it('reads nothing of a repository found archived or with issues off, even tracked', () => {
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
      WIDGETS
    )
    expect(view.items).toEqual([])
    expect(view.overview.repositories.map((each) => [each.excluded, each.tracked])).toEqual([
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

  it('keeps no credential a saved reason, field name or problem holds, and leaves its issues uncertain', () => {
    const state = withWidgets(false)
    const entry = state.repositories['acme/widgets']
    const marker = 'MARKER0123456789abcdef'
    const shown = (repository: unknown) => {
      const read = saved({ ...state, repositories: { 'acme/widgets': repository } })
      const view = incomingView(ACCOUNT, read, WIDGETS)
      return { read, text: JSON.stringify([read, view]), view }
    }
    for (const tainted of [
      { ...entry, fieldsProblem: `GH_TOKEN=${marker}` },
      { ...entry, fieldsProblem: `Authorization: Basic ${marker}` },
      { ...entry, fieldsProblem: 'Anything else it says.' },
      { ...entry, fields: [`token: ${marker}`] }
    ]) {
      const { read, text, view } = shown(tainted)
      expect(text).not.toContain(marker)
      expect(read.repositories['acme/widgets']?.fields).toEqual([])
      // Never read as ordinary: its issue stays listed, uncertain.
      expect(view.items).toHaveLength(1)
      expect(view.overview.repositories[0]?.evidence).toEqual({
        kind: 'uncertain',
        message: 'Its workflow field isn’t known for sure.'
      })
    }
    // Its own reasons are kept as they are; one saved before they were, absent, is none.
    const conflicting = 'Workspace projects name different workflow fields for it.'
    expect(
      shown({ ...entry, fieldsProblem: conflicting }).view.overview.repositories[0]?.evidence
    ).toEqual({ kind: 'uncertain', message: conflicting })
    const { fieldsProblem: _absent, ...older } = entry ?? {}
    expect(shown(older).read.repositories['acme/widgets']?.fieldsProblem).toBeNull()
    // A saved problem, of the repository or the whole read, is kept without the credential.
    const problems = shown({ ...entry, problem: `GH_TOKEN=${marker} gh failed` })
    expect(problems.text).not.toContain(marker)
    const whole = saved({ ...state, problem: { kind: 'failed', message: `password: ${marker}` } })
    expect(JSON.stringify(whole)).not.toContain(marker)
  })

  it('counts as owned, and so stoppable, a repository a discovery stopping short kept from before', () => {
    const kept = { ...withWidgets(true), owned: [owned('ada/busy')], ownedTotal: 150 }
    expect(ownedKnown(kept).map((each) => each.repository)).toEqual(['ada/busy', 'acme/widgets'])
    expect(ownedKnown(withWidgets(false)).map((each) => each.repository)).toEqual([])
  })

  it('forgets a stopped repository’s issues at once, owned or not', () => {
    expect(workflows(withoutRepository(withWidgets(false), 'ACME/widgets'))).toEqual([])
    expect(workflows(withoutRepository(withWidgets(true), 'acme/widgets'), NO_TRACKING)).toEqual([])
  })

  it('shows nothing kept of a repository stopped or no longer tracked, and one tracked unread as unread', () => {
    expect(workflows(withWidgets(true), { tracked: [], stopped: ['Acme/Widgets'] })).toEqual([])
    expect(workflows(withWidgets(false), NO_TRACKING)).toEqual([])
    const fresh = incomingView(ACCOUNT, NO_INCOMING, { tracked: ['acme/new'], stopped: [] })
    expect(fresh.items).toEqual([])
    expect(fresh.overview.repositories).toEqual([
      expect.objectContaining({
        repository: 'acme/new',
        tracked: true,
        readAt: null,
        evidence: null
      })
    ])
    expect(
      incomingView(ACCOUNT, NO_INCOMING, { tracked: [], stopped: ['acme/old'] }).overview.stopped
    ).toEqual(['acme/old'])
  })
})

describe('an owned repository’s id', () => {
  it('is discovery’s when its read kept none: a confirmed zero names it like its pull requests do', () => {
    const tool = owned('ada/tool', { id: 'R_kgDOtool', openIssues: 0 })
    const { repositories } = incomingPlan({
      owned: [tool],
      total: 1,
      previous: NO_INCOMING,
      tracking: { tracked: [], stopped: [] },
      classify,
      now: NOW
    })
    const state = saved({
      ...NO_INCOMING,
      syncedAt: NOW,
      owned: [tool],
      ownedTotal: 1,
      repositories
    })
    expect(
      incomingView(ACCOUNT, state, { tracked: [], stopped: [] }).overview.repositories
    ).toMatchObject([{ repository: 'ada/tool', id: 'R_kgDOtool' }])
  })
})

describe('an excluded repository’s id', () => {
  const entry = { repository: 'acme/widgets', owned: false, fields: [], fieldsProblem: null }
  const tracking = { tracked: ['acme/widgets'], stopped: [] }
  const idOf = (state: IncomingState): (string | null)[] =>
    incomingView(ACCOUNT, saved(state), tracking).overview.repositories.map((each) => each.id)
  const excluded = (read: Record<string, unknown> | null, before = withWidgets(false)) =>
    repositoryRead({
      account: ACCOUNT,
      entry,
      before: before.repositories['acme/widgets'],
      read,
      failed: null,
      now: NOW
    })

  it('is the one the answer that excluded it gave, kept across a restart with nothing else of it', () => {
    for (const changes of [{ isArchived: true }, { hasIssuesEnabled: false }]) {
      const state = excluded(answered('acme/widgets', { ...changes, id: 'R_kgDOwidgets' }))
      expect(state.read).toBeNull()
      expect(idOf({ ...NO_INCOMING, repositories: { 'acme/widgets': state } })).toEqual([
        'R_kgDOwidgets'
      ])
    }
  })

  it('is discovery’s current one when it has one', () => {
    const state = excluded(answered('acme/widgets', { isArchived: true, id: 'R_kgDOwidgets' }))
    expect(
      idOf({
        ...NO_INCOMING,
        owned: [owned('acme/widgets', { id: 'R_kgDOcurrent', archived: true })],
        repositories: { 'acme/widgets': state }
      })
    ).toEqual(['R_kgDOcurrent'])
  })

  it('is never carried from an earlier answer: one without an id, a failure or another repository leaves none', () => {
    const before = excluded(answered('acme/widgets', { isArchived: true, id: 'R_kgDOwidgets' }))
    const earlier = { ...NO_INCOMING, repositories: { 'acme/widgets': before } }
    for (const read of [
      answered('acme/widgets', { isArchived: true }),
      answered('acme/widgets', { isArchived: true, id: `ghp_${'x'.repeat(36)}` }),
      answered('acme/renamed', { isArchived: true, id: 'R_kgDOrenamed' }),
      null
    ])
      expect(
        idOf({ ...NO_INCOMING, repositories: { 'acme/widgets': excluded(read, earlier) } })
      ).toEqual([null])
  })
})
