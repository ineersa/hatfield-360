import { describe, expect, it } from 'vitest'
import type {
  IncomingRepository,
  OwnedRepository,
  PullRequestItem
} from '../../shared/github-attention-api'
import type { RepositoryListing } from '../../shared/github-attention'
import {
  changedRules,
  HIDDEN_LIMIT,
  IGNORED_LIMIT,
  NO_RULES,
  visibilityChangeOf,
  visibilityFileOf,
  visibilityFileText,
  visibilityOf
} from './attention-visibility'

const ADA = { host: 'github.com', login: 'ada' }
const TOKEN = ['ghp', 'a'.repeat(36)].join('_')

const item = (
  number: number,
  id: string | null,
  repository = 'acme/widgets',
  repositoryId: string | null = 'R_widgets'
): PullRequestItem => ({
  key: `github.com/${repository}#${number}`,
  id,
  repositoryId,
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
  activityAt: '2026-11-01T09:00:00Z',
  marks: { responseAt: null, changeRequests: [], failingChecks: [], conflicting: false }
})

const owned = (repository: string, id: string | null): OwnedRepository => ({
  repository,
  id,
  fork: false,
  archived: false,
  issuesEnabled: true,
  openIssues: 0
})

const tracked = (repository: string, id: string | null): IncomingRepository => ({
  repository,
  id,
  owned: false,
  pinned: true,
  pinnedField: null,
  readAt: null,
  baselineAt: null,
  evidence: null,
  partial: false,
  problem: null,
  excluded: null
})

const listing = (
  items: PullRequestItem[],
  ownedRepositories: OwnedRepository[] = [],
  repositories: IncomingRepository[] = []
): RepositoryListing => ({ items, incoming: { owned: ownedRepositories, repositories } })

const saved = (accounts: unknown[]): string => JSON.stringify({ version: 1, accounts })

/** `count` hidden repositories, each under its own id. */
const hidden = (count: number) =>
  Array.from({ length: count }, (_unused, index) => ({
    id: `R_${index + 1000}`,
    name: `acme/repo-${index}`
  }))

describe('visibilityFileOf', () => {
  it('holds no rules without a file, and reads back what it writes', () => {
    expect(visibilityFileOf(null)).toEqual(new Map())
    const file = new Map([
      [
        'github.com ada',
        {
          ignored: [{ id: 'PR_kwDOAA1', name: 'acme/widgets#7' }],
          hidden: [{ id: 'R_kgDOAA2', name: 'acme/gears' }]
        }
      ],
      // An account without rules isn't written.
      ['github.com eve', NO_RULES]
    ])
    const text = visibilityFileText(file)
    expect(text).not.toContain('eve')
    expect(visibilityFileOf(text)).toEqual(new Map([...file].slice(0, 1)))
  })

  it('can’t be trusted whole when anything in it is damaged: nothing is dropped or pretended away', () => {
    const rules = { host: 'github.com', login: 'ada', ignored: [], hidden: [] }
    for (const text of [
      '{',
      JSON.stringify({ version: 2, accounts: [rules] }),
      saved([rules, rules]),
      saved([{ ...rules, login: TOKEN }]),
      saved([{ ...rules, host: 'example.com' }]),
      saved([{ ...rules, ignored: [{ id: TOKEN, name: 'acme/widgets#7' }] }]),
      saved([{ ...rules, ignored: [{ id: 'PR_id1', name: 'acme/widgets' }] }]),
      saved([{ ...rules, hidden: [{ id: 'R_id1', name: `acme/${TOKEN}` }] }]),
      saved([
        {
          ...rules,
          ignored: [
            { id: 'PR_id1', name: 'acme/widgets#7' },
            { id: 'PR_id1', name: 'acme/widgets#8' }
          ]
        }
      ]),
      saved([
        {
          ...rules,
          ignored: Array.from({ length: IGNORED_LIMIT + 1 }, (_unused, index) => ({
            id: `PR_${index + 1000}`,
            name: `acme/widgets#${index + 1}`
          }))
        }
      ])
    ])
      expect(visibilityFileOf(text)).toBeNull()
  })

  it('gives the window no rules to trust when the file can’t be read', () => {
    expect(visibilityOf(null, ADA)).toEqual({ status: 'unreadable' })
    expect(visibilityOf(new Map(), ADA)).toEqual({ status: 'ready', ignored: [], hidden: [] })
  })
})

describe('visibilityChangeOf', () => {
  it('refuses ids and names shaped like credentials, and changes it doesn’t know', () => {
    expect(visibilityChangeOf({ change: 'restore', id: TOKEN })).toBeNull()
    expect(
      visibilityChangeOf({ change: 'hide', repository: `acme/${TOKEN}`, id: 'R_id1' })
    ).toBeNull()
    expect(visibilityChangeOf({ change: 'pin', id: 'R_id1' })).toBeNull()
    expect(visibilityChangeOf({ change: 'show', id: 'R_id1' })).toEqual({
      change: 'show',
      id: 'R_id1'
    })
  })
})

describe('changedRules', () => {
  it('ignores the item listed now under the key, with the id the window was shown', () => {
    const done = changedRules(
      NO_RULES,
      { change: 'ignore', key: 'github.com/acme/widgets#7', id: 'PR_7' },
      ADA,
      listing([item(7, 'PR_7')])
    )
    expect(done).toEqual({
      status: 'done',
      rules: { ignored: [{ id: 'PR_7', name: 'acme/widgets#7' }], hidden: [] }
    })
  })

  it('ignores nothing that isn’t listed now, another item under the same key, or one read without an id', () => {
    const ignore = { change: 'ignore', key: 'github.com/acme/widgets#7', id: 'PR_7' } as const
    expect(changedRules(NO_RULES, ignore, ADA, listing([]))).toEqual({ status: 'changed' })
    // The name was taken by another repository: its #7 is another pull request.
    expect(changedRules(NO_RULES, ignore, ADA, listing([item(7, 'PR_other')]))).toEqual({
      status: 'changed'
    })
    expect(changedRules(NO_RULES, ignore, ADA, listing([item(7, null)]))).toEqual({
      status: 'changed'
    })
  })

  it('restores a rule by its id, listed or not', () => {
    const rules = { ignored: [{ id: 'PR_7', name: 'acme/old#7' }], hidden: [] }
    expect(changedRules(rules, { change: 'restore', id: 'PR_7' }, ADA, listing([]))).toEqual({
      status: 'done',
      rules: NO_RULES
    })
    expect(changedRules(rules, { change: 'restore', id: 'PR_8' }, ADA, listing([]))).toEqual({
      status: 'changed'
    })
  })

  it('hides a repository by the id listed under its name now, kept under that name as listed', () => {
    const done = changedRules(
      NO_RULES,
      { change: 'hide', repository: 'ACME/Gears', id: 'R_gears' },
      ADA,
      listing([], [owned('acme/gears', 'R_gears')])
    )
    expect(done).toEqual({
      status: 'done',
      rules: { ignored: [], hidden: [{ id: 'R_gears', name: 'acme/gears' }] }
    })
  })

  it('hides nothing a name may stand for twice, or that was read without an id', () => {
    const hide = { change: 'hide', repository: 'acme/gears', id: 'R_gears' } as const
    // Renamed away, and another repository made under the old name.
    const reused = listing(
      [item(1, 'PR_id1', 'acme/gears', 'R_new')],
      [owned('acme/gears', 'R_gears')]
    )
    expect(changedRules(NO_RULES, hide, ADA, reused)).toEqual({ status: 'changed' })
    expect(
      changedRules(NO_RULES, hide, ADA, listing([], [], [tracked('acme/gears', null)]))
    ).toEqual({ status: 'changed' })
    expect(changedRules(NO_RULES, hide, ADA, listing([]))).toEqual({ status: 'changed' })
  })

  it('refuses past the limit instead of dropping a rule', () => {
    const full = {
      ignored: Array.from({ length: IGNORED_LIMIT }, (_unused, index) => ({
        id: `PR_${index + 1000}`,
        name: `acme/widgets#${index + 100}`
      })),
      hidden: []
    }
    const refused = changedRules(
      full,
      { change: 'ignore', key: 'github.com/acme/widgets#7', id: 'PR_7' },
      ADA,
      listing([item(7, 'PR_7')])
    )
    expect(refused.status).toBe('invalid')
  })

  it('hides at most 200 repositories: the last one fits, one more is refused, and a full file reads back', () => {
    const hide = { change: 'hide', repository: 'acme/gears', id: 'R_gears' } as const
    const gears = listing([], [owned('acme/gears', 'R_gears')])
    const last = changedRules({ ignored: [], hidden: hidden(HIDDEN_LIMIT - 1) }, hide, ADA, gears)
    expect(last.status === 'done' ? last.rules.hidden.length : last.status).toBe(HIDDEN_LIMIT)
    expect(
      changedRules({ ignored: [], hidden: hidden(HIDDEN_LIMIT) }, hide, ADA, gears).status
    ).toBe('invalid')
    // Restoring one of a full list makes room again.
    const full = { ignored: [], hidden: hidden(HIDDEN_LIMIT) }
    expect(changedRules(full, { change: 'show', id: 'R_1000' }, ADA, gears).status).toBe('done')
    const rules = { host: 'github.com', login: 'ada', ignored: [] }
    expect(visibilityFileOf(saved([{ ...rules, hidden: hidden(HIDDEN_LIMIT) }]))).not.toBeNull()
    expect(visibilityFileOf(saved([{ ...rules, hidden: hidden(HIDDEN_LIMIT + 1) }]))).toBeNull()
  })
})
