import { describe, expect, it } from 'vitest'
import { AUTHORED_LIMIT, AUTHORED_MAX_PAGES } from '../../shared/github-attention-api'
import {
  AUTHORED_PAGE,
  type AuthoredPage,
  authoredPage,
  authoredSearch,
  type AuthoredSession,
  continuable,
  continuedListing,
  listingView
} from './authored-issues'
import { classification } from './incoming-sources'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const STAGES = ['TODO', 'IN-PROGRESS', 'CODE-REVIEW', 'DONE', 'CANCELLED']
const STATUS = {
  __typename: 'IssueFieldSingleSelect',
  id: 'F1',
  name: 'Workflow',
  options: STAGES.map((option) => ({ id: `F1-${option}`, name: option }))
}
/** No workflow field named anywhere: Tasks' projects read, none for these repositories. */
const NO_FIELDS = (repository: string) => classification(repository, new Map(), new Map())
// A harmless marker standing in for a credential's value: it must never survive.
const MARK = 'SENTINEL'

type Node = {
  number: number
  repository?: string
  author?: string | null
  kind?: string
  state?: string
  body?: string
  title?: string
  updatedAt?: string
  fields?: unknown[]
  hidden?: boolean
  stage?: string
}
const node = (each: Node) => ({
  __typename: each.kind ?? 'Issue',
  number: each.number,
  title: each.title ?? `Report ${each.number}`,
  body: each.body ?? `It breaks.\n\nSecond paragraph ${each.number}.`,
  state: each.state ?? 'OPEN',
  updatedAt: each.updatedAt ?? `2026-12-1${each.number % 10}T10:00:00Z`,
  author: each.author === null ? null : { login: each.author ?? 'ada' },
  comments: { totalCount: 2 },
  repository: {
    nameWithOwner: each.repository ?? 'acme/widgets',
    viewerCanSeeIssueFields: each.hidden !== true,
    issueFields: { pageInfo: { hasNextPage: false }, nodes: each.fields ?? [] }
  },
  issueFieldValues: {
    pageInfo: { hasNextPage: false },
    nodes:
      each.stage === undefined
        ? []
        : [{ name: each.stage, optionId: `F1-${each.stage}`, field: { id: 'F1' } }]
  }
})
type Answer = {
  viewer?: string
  total?: number
  next?: unknown
  hasNextPage?: unknown
  /** Results GitHub answers null for: issues it won't show here (an SSO-protected organization). */
  unreadable?: number
}
const answer = (nodes: Node[], options: Answer = {}) =>
  JSON.stringify({
    data: {
      viewer: { login: options.viewer ?? 'ada' },
      search: {
        issueCount: options.total ?? nodes.length,
        pageInfo: {
          hasNextPage: options.hasNextPage ?? options.next !== undefined,
          endCursor: options.next ?? null
        },
        nodes: [...nodes.map(node), ...Array.from({ length: options.unreadable ?? 0 }, () => null)]
      }
    }
  })
const read = (nodes: Node[], options: Answer = {}, state: 'open' | 'closed' = 'open') => {
  const page = authoredPage(answer(nodes, options), ACCOUNT, state, NO_FIELDS)
  if (page === null || page === 'other-viewer') throw new Error('The page was not read.')
  return page
}

describe('authoredPage', () => {
  it('lists only issues the account opened, anywhere, with a link built from what it verified', () => {
    const page = read(
      [
        { number: 1, repository: 'acme/widgets' },
        // A report in someone else's project, which no source tracks.
        { number: 2, repository: 'lin/tool' },
        { number: 3, kind: 'PullRequest' },
        { number: 4, author: 'lin' },
        { number: 5, author: null },
        // Named like a credential, or with a dot segment that would link elsewhere: never kept.
        { number: 6, repository: `ghp_${'A1b2C3d4E5'.repeat(4)}/x` },
        { number: 7, repository: 'demo/..' }
      ],
      { total: 40, next: 'Y3Vyc29yOjI1' }
    )
    expect(page.items.map((item) => [item.key, item.url, item.state, item.comments])).toEqual([
      ['github.com/acme/widgets#1', 'https://github.com/acme/widgets/issues/1', 'open', 2],
      ['github.com/lin/tool#2', 'https://github.com/lin/tool/issues/2', 'open', 2]
    ])
    // GitHub's count stays as it says; what was left out is counted apart.
    expect([page.total, page.skipped, page.next]).toEqual([40, 5, 'Y3Vyc29yOjI1'])
  })

  it('tells workflow tasks apart, and keeps an issue it can’t tell uncertain, never ordinary', () => {
    const page = authoredPage(
      answer([
        { number: 1, fields: [STATUS], stage: 'IN-PROGRESS' },
        { number: 2, fields: [STATUS] },
        // Named nowhere, a field holding the stages still makes its issues uncertain.
        { number: 3, repository: 'lin/tool', fields: [STATUS], stage: 'TODO' },
        { number: 4, repository: 'lin/tool', hidden: true }
      ]),
      ACCOUNT,
      'open',
      (repository) =>
        classification(repository, new Map([['acme/widgets', ['Workflow']]]), new Map())
    )
    expect(
      page !== null && page !== 'other-viewer'
        ? page.items.map((item) => [item.number, item.workflow])
        : page
    ).toEqual([
      [1, 'task'],
      [2, 'none'],
      [3, 'uncertain'],
      [4, 'uncertain']
    ])
    // Its field not known for sure (workspace settings disagree, Tasks unreadable): never ordinary.
    for (const unknown of [
      (repository: string) =>
        classification(repository, new Map([['acme/widgets', ['Workflow', 'Stage']]]), new Map()),
      (repository: string) => classification(repository, new Map(), null)
    ]) {
      const doubtful = authoredPage(
        answer([{ number: 2, fields: [STATUS] }]),
        ACCOUNT,
        'open',
        unknown
      )
      expect(
        doubtful !== null && doubtful !== 'other-viewer'
          ? doubtful.items.map((item) => item.workflow)
          : doubtful
      ).toEqual(['uncertain'])
    }
  })

  it('makes titles and excerpts safe whole before cutting them', () => {
    const [item] = read([
      {
        number: 1,
        title: `Leaked ghp_${'A1b2C3d4E5'.repeat(4)} here`,
        body: `GH_TOKEN=${MARK} and https://x.test/a?sig=${MARK}\n\nmore`
      }
    ]).items
    expect(item?.title).toBe('Leaked [redacted] here')
    expect(item?.excerpt).not.toContain(MARK)
    expect(item?.excerpt).toContain('[redacted] and https://x.test/a')
  })

  it('keeps only canonical instants, leaving out an issue whose time is anything else', () => {
    const page = read([
      { number: 1, updatedAt: '2026-12-01T10:00:00.5Z' },
      { number: 2, updatedAt: `2026-12-01 (GH_TOKEN=${MARK})` },
      { number: 3, updatedAt: '2026-12-01' }
    ])
    expect(page.items.map((item) => item.updatedAt)).toEqual(['2026-12-01T10:00:00.500Z'])
    expect(page.skipped).toBe(2)
    expect(JSON.stringify(page)).not.toContain(MARK)
  })

  it('leaves out, one by one, results it can’t show, and lists each issue once', () => {
    const page = read(
      [{ number: 1 }, { number: 2, state: 'CLOSED' }, { number: 1, repository: 'ACME/Widgets' }],
      { total: 4, unreadable: 1 }
    )
    expect(page.items.map((item) => item.number)).toEqual([1])
    expect([page.total, page.skipped]).toEqual([4, 3])
  })

  it('refuses another login’s answer, paging it can’t trust, or a cursor it wouldn’t pass on', () => {
    const page = (options: Answer) =>
      authoredPage(answer([{ number: 1 }], options), ACCOUNT, 'open', NO_FIELDS)
    expect(page({ viewer: 'lin' })).toBe('other-viewer')
    expect(page({ hasNextPage: 'yes' })).toBe(null)
    // A cursor it won't pass on ends the listing; the page's issues still show, never the cursor.
    for (const next of [`GH_TOKEN=${MARK}`, 'a b', '', null]) {
      const answered = page({ hasNextPage: true, next })
      expect(
        answered !== null &&
          answered !== 'other-viewer' && [
            answered.items.length,
            answered.next,
            answered.cursorRefused
          ]
      ).toEqual([1, null, true])
      expect(JSON.stringify(answered)).not.toContain(MARK)
    }
    expect(authoredPage('not json', ACCOUNT, 'open', NO_FIELDS)).toBe(null)
  })

  it('searches issues the viewer authored, in the state asked', () => {
    expect(authoredSearch('closed')).toBe('is:issue author:@me state:closed sort:updated-desc')
  })
})

const issues = (from: number, to: number, repository = 'acme/widgets'): Node[] =>
  Array.from({ length: to - from + 1 }, (_unused, index) => ({ number: from + index, repository }))
const listed = (pages: AuthoredPage[]): AuthoredSession =>
  pages.reduce<AuthoredSession | null>(
    (before, page) => continuedListing(before, page, 1, 'open', '2026-12-17T10:00:00.000Z'),
    null
  ) ?? continuedListing(null, read([]), 1, 'open', '2026-12-17T10:00:00.000Z')

describe('listings', () => {
  it('confirms a zero only when GitHub counted none and nothing was left out', () => {
    expect(listingView(listed([read([])]))).toMatchObject({
      total: 0,
      incomplete: false,
      more: false
    })
    // Every result unreadable, or a count with nothing to show for it: not a zero.
    expect(listingView(listed([read([], { total: 2, unreadable: 2 })])).incomplete).toBe(true)
    expect(listingView(listed([read([], { total: 3 })])).incomplete).toBe(true)
  })

  it('lists each issue once across pages, whatever the case of its name', () => {
    const view = listingView(
      listed([
        read(issues(1, 2), { total: 3, next: 'c1' }),
        read([{ number: 2, repository: 'Acme/Widgets' }, { number: 3 }], { total: 3 })
      ])
    )
    expect(view.items.map((item) => item.number)).toEqual([1, 2, 3])
    // The repeat means an issue moved while it was read: one may have been passed over.
    expect([view.skipped, view.incomplete, view.more]).toEqual([1, true, false])
  })

  it('stops at a cursor given again instead of offering Load more for ever', () => {
    const session = listed([
      read(issues(1, 1), { total: 9, next: 'c1' }),
      read(issues(2, 2), { total: 9, next: 'c1' })
    ])
    expect(continuable(session)).toBe(false)
    expect(listingView(session)).toMatchObject({ more: false, incomplete: true })
    // A cursor it won't pass on ends it the same way, keeping what the page held.
    const refused = listed([read(issues(1, 2), { total: 9, hasNextPage: true, next: 'a b' })])
    expect(listingView(refused)).toMatchObject({ more: false, capped: false, incomplete: true })
    expect(refused.items).toHaveLength(2)
  })

  it('ends after its pages even when they hold nothing it can show', () => {
    const empty = read([], { total: 500, unreadable: AUTHORED_PAGE, next: 'c' })
    const pages = Array.from({ length: AUTHORED_MAX_PAGES }, (_unused, index) =>
      read([], { total: 500, unreadable: AUTHORED_PAGE, next: `c${index}` })
    )
    expect(continuable(listed([empty]))).toBe(true)
    expect(listingView(listed(pages))).toMatchObject({
      more: false,
      capped: true,
      incomplete: true
    })
  })

  it('keeps at most its limit of rows and says the rest are on GitHub', () => {
    const pages = Array.from({ length: AUTHORED_MAX_PAGES }, (_unused, index) =>
      read(issues(index * AUTHORED_PAGE + 1, (index + 1) * AUTHORED_PAGE, `acme/r${index}`), {
        total: 900,
        next: `c${index}`
      })
    )
    const view = listingView(listed(pages))
    expect(view.items).toHaveLength(AUTHORED_LIMIT)
    expect([view.more, view.capped, view.incomplete]).toEqual([false, true, false])
  })
})
