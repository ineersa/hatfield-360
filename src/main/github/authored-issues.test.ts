import { describe, expect, it } from 'vitest'
import { authoredPage, authoredSearch } from './authored-issues'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const STAGES = ['TODO', 'IN-PROGRESS', 'CODE-REVIEW', 'DONE', 'CANCELLED']
const STATUS = {
  __typename: 'IssueFieldSingleSelect',
  id: 'F1',
  name: 'Workflow',
  options: STAGES.map((option) => ({ id: `F1-${option}`, name: option }))
}

type Node = {
  number: number
  repository?: string
  author?: string | null
  kind?: string
  state?: string
  body?: string
  title?: string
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
  updatedAt: `2026-12-1${each.number % 10}T10:00:00Z`,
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
const answer = (
  nodes: Node[],
  options: { viewer?: string; total?: number; next?: string; unreadable?: number } = {}
) =>
  JSON.stringify({
    data: {
      viewer: { login: options.viewer ?? 'ada' },
      search: {
        issueCount: options.total ?? nodes.length,
        pageInfo: { hasNextPage: options.next !== undefined, endCursor: options.next ?? null },
        // GitHub answers null for an issue it won't show here (an SSO-protected organization).
        nodes: [...nodes.map(node), ...Array.from({ length: options.unreadable ?? 0 }, () => null)]
      }
    }
  })
const none = (): string[] => []

describe('authoredPage', () => {
  it('lists only issues the account opened, anywhere, with a link built from what it verified', () => {
    const page = authoredPage(
      answer(
        [
          { number: 1, repository: 'acme/widgets' },
          // A report in someone else's project, which no source tracks.
          { number: 2, repository: 'lin/tool' },
          { number: 3, kind: 'PullRequest' },
          { number: 4, author: 'lin' },
          { number: 5, author: null },
          // A repository named like a credential is never kept or counted.
          { number: 6, repository: 'ghp_abcdefghijklmnopqrstuvwxyz0123/x' }
        ],
        { total: 40, next: 'cursor-1' }
      ),
      ACCOUNT,
      'open',
      none
    )
    expect(page?.items.map((item) => [item.key, item.url, item.state, item.comments])).toEqual([
      ['github.com/acme/widgets#1', 'https://github.com/acme/widgets/issues/1', 'open', 2],
      ['github.com/lin/tool#2', 'https://github.com/lin/tool/issues/2', 'open', 2]
    ])
    expect(page?.total).toBe(36)
    expect(page?.next).toBe('cursor-1')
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
      (repository) => (repository === 'acme/widgets' ? ['Workflow'] : [])
    )
    expect(page?.items.map((item) => [item.number, item.workflow])).toEqual([
      [1, 'task'],
      [2, 'none'],
      [3, 'uncertain'],
      [4, 'uncertain']
    ])
  })

  it('leaves out, one by one, issues the search still lists in the other state or can’t show', () => {
    const page = authoredPage(
      answer([{ number: 1 }, { number: 2, state: 'CLOSED' }], { total: 3, unreadable: 1 }),
      ACCOUNT,
      'open',
      none
    )
    expect(page?.items.map((item) => item.number)).toEqual([1])
    expect(page?.total).toBe(1)
  })

  it('makes titles and excerpts safe before cutting them', () => {
    const page = authoredPage(
      answer([
        {
          number: 1,
          title: 'Leaked ghp_abcdefghijklmnopqrstuvwxyz0123 here',
          body: 'GH_TOKEN=supersecretvalue and https://x.test/a?sig=abc\n\nmore'
        }
      ]),
      ACCOUNT,
      'open',
      none
    )
    const [item] = page?.items ?? []
    expect(item?.title).toBe('Leaked [redacted] here')
    expect(item?.excerpt).not.toContain('supersecretvalue')
    expect(item?.excerpt).not.toContain('sig=abc')
    expect(item?.excerpt).toContain('[redacted] and https://x.test/a')
  })

  it('refuses another login’s answer, another state’s, or one it doesn’t know', () => {
    expect(authoredPage(answer([{ number: 1 }], { viewer: 'lin' }), ACCOUNT, 'open', none)).toBe(
      null
    )
    expect(authoredPage(answer([{ number: 1, state: 'MERGED' }]), ACCOUNT, 'open', none)).toBe(null)
    expect(authoredPage('not json', ACCOUNT, 'open', none)).toBe(null)
  })

  it('searches issues the viewer authored, in the state asked', () => {
    expect(authoredSearch('closed')).toBe('is:issue author:@me state:closed sort:updated-desc')
  })
})
