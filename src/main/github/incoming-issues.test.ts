import { describe, expect, it } from 'vitest'
import {
  carriedOver,
  incomingIssues,
  issueDetails,
  issuesAnswer,
  NO_ISSUES,
  ownedPage,
  storedRepository
} from './incoming-issues'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const BASELINE = '2026-12-13T12:00:00Z'

const STAGES = ['TODO', 'IN-PROGRESS', 'CODE-REVIEW', 'DONE', 'CANCELLED']
/** A single-select issue field; with the workflow's stages unless `options` says otherwise. */
const field = (id: string, name: string, options = STAGES) => ({
  __typename: 'IssueFieldSingleSelect',
  id,
  name,
  options: options.map((option) => ({ id: `${id}-${option}`, name: option }))
})
const value = (fieldId: string, option: string) => ({
  name: option,
  optionId: `${fieldId}-${option}`,
  field: { id: fieldId }
})

type Node = {
  number: number
  createdAt: string
  author?: string | null
  values?: ReturnType<typeof value>[]
  moreValues?: boolean
  /** The issue's field values as GitHub would answer, in place of `values`; undefined leaves them out. */
  rawValues?: unknown
  comments?: { author: string; createdAt: string }[]
}
const issueNode = (node: Node) => ({
  number: node.number,
  title: `Report ${node.number}`,
  body: `It breaks.\n\nSecond paragraph ${node.number}.`,
  createdAt: node.createdAt,
  author: node.author === null ? null : { __typename: 'User', login: node.author ?? 'lin' },
  issueFieldValues:
    'rawValues' in node
      ? node.rawValues
      : { pageInfo: { hasNextPage: node.moreValues ?? false }, nodes: node.values ?? [] },
  comments: {
    totalCount: node.comments?.length ?? 0,
    nodes: (node.comments ?? []).map((comment) => ({
      author: { __typename: 'User', login: comment.author },
      createdAt: comment.createdAt
    }))
  }
})

/** One repository answered as GitHub would, read through the batch query's parser as the app keeps it. */
function read(
  nodes: Node[],
  options: { fields?: unknown[]; hidden?: boolean; total?: number; moreFields?: boolean } = {}
): Record<string, unknown> {
  const json = JSON.stringify({
    data: {
      viewer: { login: 'ada' },
      r0: {
        nameWithOwner: 'acme/widgets',
        viewerCanSeeIssueFields: options.hidden !== true,
        issueFields: {
          pageInfo: { hasNextPage: options.moreFields ?? false },
          nodes: options.fields ?? []
        },
        issues: { totalCount: options.total ?? nodes.length, nodes: nodes.map(issueNode) }
      }
    }
  })
  const answer = issuesAnswer(json, 1)
  const repository = answer?.repositories[0]
  if (!repository) throw new Error('The answer was not read.')
  return repository
}

const shown = (
  repository: Record<string, unknown>,
  options: {
    fields?: string[]
    fieldsProblem?: string
    baselineAt?: string
    carried?: unknown[]
  } = {}
) =>
  incomingIssues({
    account: ACCOUNT,
    repository: 'acme/widgets',
    read: repository,
    carried: options.carried ?? [],
    fields: options.fields ?? [],
    fieldsProblem: options.fieldsProblem ?? null,
    baselineAt: options.baselineAt ?? BASELINE,
    confirmed: true
  })

const summary = (repository: Record<string, unknown>, fields: string[] = []) =>
  shown(repository, { fields })?.items.map(
    (item) => `${item.number}:${item.reason}:${item.workflow}`
  )

/** How the issues read with a `Workflow` field named are told apart. */
const workflow = (repository: Record<string, unknown>) =>
  shown(repository, { fields: ['Workflow'] })?.items.map((item) => item.workflow)

describe('incomingIssues', () => {
  it('shows on the first read only issues opened in the 7 days before it, as recent, others’ only; new ones after', () => {
    const repository = read([
      { number: 9, createdAt: '2026-12-12T08:00:00Z' },
      { number: 8, createdAt: '2026-12-11T08:00:00Z', author: 'ada' },
      { number: 7, createdAt: '2026-12-06T13:00:00Z' },
      { number: 6, createdAt: '2026-12-01T08:00:00Z' }
    ])
    expect(summary(repository)).toEqual(['9:recent-issue:none', '7:recent-issue:none'])
    // A later read: what was opened since the baseline is new, and still shown however old it gets.
    const later = shown(repository, { baselineAt: '2026-12-10T00:00:00Z' })?.items
    expect(later?.map((item) => `${item.number}:${item.reason}`)).toEqual([
      '9:new-issue',
      '7:recent-issue'
    ])
    expect(later?.[0]).toMatchObject({
      key: 'github.com/acme/widgets#9',
      url: 'https://github.com/acme/widgets/issues/9',
      excerpt: 'It breaks.',
      author: 'lin',
      confirmed: true
    })
  })

  it('leaves out an issue converted to a task in a named field, in any of those named', () => {
    const fields = [field('F1', 'Workflow'), field('F2', 'Status')]
    const repository = read(
      [
        { number: 3, createdAt: '2026-12-12T08:00:00Z', values: [value('F2', 'TODO')] },
        { number: 2, createdAt: '2026-12-12T07:00:00Z' }
      ],
      { fields }
    )
    expect(summary(repository, ['Workflow', 'Status'])).toEqual(['2:recent-issue:none'])
    expect(shown(repository, { fields: ['Workflow', 'Status'] })?.evidence).toEqual({
      kind: 'fields',
      names: ['Workflow', 'Status'],
      unmapped: []
    })
  })

  it('holds an issue apart when an unnamed field with the workflow’s stages has a value, not when none is set', () => {
    const fields = [field('F1', 'Hatfield Status'), field('F3', 'Priority', ['High', 'Low'])]
    const repository = read(
      [
        { number: 5, createdAt: '2026-12-12T08:00:00Z', values: [value('F1', 'IN-PROGRESS')] },
        { number: 4, createdAt: '2026-12-12T07:00:00Z', values: [value('F3', 'High')] }
      ],
      { fields }
    )
    expect(summary(repository)).toEqual(['5:recent-issue:uncertain', '4:recent-issue:none'])
    expect(shown(repository)?.evidence).toEqual({ kind: 'unmapped', names: ['Hatfield Status'] })
    // Named, the same field makes #5 a task.
    expect(summary(repository, ['Hatfield Status'])).toEqual(['4:recent-issue:none'])
  })

  it('tells no workflow field apart from fields it couldn’t see or tell', () => {
    const nodes = [{ number: 1, createdAt: '2026-12-12T08:00:00Z' }]
    expect(shown(read(nodes))?.evidence).toEqual({ kind: 'none' })
    expect(summary(read(nodes, { hidden: true }))).toEqual(['1:recent-issue:uncertain'])
    expect(summary(read(nodes, { moreFields: true }))).toEqual(['1:recent-issue:uncertain'])
    // A named field the repository doesn't have says nothing about which issues are tasks.
    expect(shown(read(nodes), { fields: ['Workflow'] })?.evidence).toEqual({
      kind: 'uncertain',
      message: 'No issue field is named Workflow.'
    })
    const unread = read([{ number: 1, createdAt: '2026-12-12T08:00:00Z', moreValues: true }], {
      fields: [field('F1', 'Workflow')]
    })
    expect(summary(unread, ['Workflow'])).toEqual(['1:recent-issue:uncertain'])
  })

  it('leaves every issue that may be a task uncertain, never ordinary, while its workflow field isn’t known for sure', () => {
    const fields = [field('F1', 'Hatfield Status')]
    const repository = read(
      [
        { number: 5, createdAt: '2026-12-12T08:00:00Z', values: [value('F1', 'IN-PROGRESS')] },
        { number: 4, createdAt: '2026-12-12T07:00:00Z' }
      ],
      { fields }
    )
    const problem = 'Workspace projects name different workflow fields for it.'
    const unsure = shown(repository, { fieldsProblem: problem })
    expect(unsure?.evidence).toEqual({ kind: 'uncertain', message: problem })
    expect(unsure?.items.map((item) => `${item.number}:${item.workflow}`)).toEqual([
      '5:uncertain',
      '4:uncertain'
    ])
  })

  it('never takes missing, malformed or unknown field evidence for an ordinary issue', () => {
    const nodes = [{ number: 1, createdAt: '2026-12-12T08:00:00Z' }]
    const fields = [field('F1', 'Workflow')]
    // Fields GitHub didn't give, or didn't say whether the account may see.
    expect(summary({ ...read(nodes), issueFields: null })).toEqual(['1:recent-issue:uncertain'])
    const { viewerCanSeeIssueFields: _visible, ...unsaid } = read(nodes)
    expect(summary(unsaid)).toEqual(['1:recent-issue:uncertain'])
    // An issue's values missing, or one in a form this app doesn't know.
    const issue = (values: unknown) =>
      read([{ number: 1, createdAt: '2026-12-12T08:00:00Z', rawValues: values }], { fields })
    expect(workflow(issue(undefined))).toEqual(['uncertain'])
    expect(workflow(issue({ nodes: [] }))).toEqual(['uncertain'])
    expect(
      workflow(issue({ pageInfo: { hasNextPage: false }, nodes: [{ name: 'TODO' }] }))
    ).toEqual(['uncertain'])
    // A named field's option it doesn't have may be a task; CANCELLED is one.
    const option = (name: string) =>
      issue({
        pageInfo: { hasNextPage: false },
        nodes: [{ name, optionId: `F1-${name}`, field: { id: 'F1' } }]
      })
    expect(workflow(option('ARCHIVED'))).toEqual(['uncertain'])
    expect(workflow(option('CANCELLED'))).toEqual([])
    // Another field's value comes back empty: it says nothing about tasks.
    expect(workflow(issue({ pageInfo: { hasNextPage: false }, nodes: [{}] }))).toEqual(['none'])
  })

  it('takes a confirmed zero as a read with nothing to show', () => {
    expect(shown(NO_ISSUES)).toEqual({ items: [], evidence: null, partial: false })
  })

  it('marks a newer reply from someone else, not the account or a bot', () => {
    const repository = read([
      {
        number: 1,
        createdAt: '2026-12-12T08:00:00Z',
        comments: [
          { author: 'kim', createdAt: '2026-12-12T09:00:00Z' },
          { author: 'ada', createdAt: '2026-12-12T10:00:00Z' },
          { author: 'helper[bot]', createdAt: '2026-12-12T11:00:00Z' }
        ]
      }
    ])
    expect(shown(repository)?.items[0]?.marks.responseAt).toBe('2026-12-12T09:00:00Z')
  })
})

/** `count` issues numbered down from `start`, opened a minute apart down from `newest`. */
const opened = (count: number, start: number, newest: string) =>
  Array.from({ length: count }, (_unused, index) => ({
    number: start - index,
    createdAt: new Date(Date.parse(newest) - index * 60_000).toISOString()
  }))

describe('GitHub’s ids of an issue and its repository', () => {
  it('are kept with what is read, and none for a read kept before they were', () => {
    const json = JSON.stringify({
      data: {
        viewer: { login: 'ada' },
        r0: {
          id: 'R_kgDOwidgets',
          nameWithOwner: 'acme/widgets',
          viewerCanSeeIssueFields: true,
          issueFields: { pageInfo: { hasNextPage: false }, nodes: [] },
          issues: {
            totalCount: 1,
            nodes: [{ ...issueNode({ number: 5, createdAt: BASELINE }), id: 'I_kwDOfive' }]
          }
        }
      }
    })
    const repository = issuesAnswer(json, 1)?.repositories[0]
    if (!repository) throw new Error('The answer was not read.')
    // Read back from the cache, as kept.
    const stored = storedRepository(JSON.parse(JSON.stringify(repository)))
    if (!stored) throw new Error('Not kept')
    expect(shown(stored)?.items[0]).toMatchObject({
      id: 'I_kwDOfive',
      repositoryId: 'R_kgDOwidgets'
    })
    expect(shown(read([{ number: 5, createdAt: BASELINE }]))?.items[0]).toMatchObject({
      id: null,
      repositoryId: null
    })
  })
})

describe('carriedOver', () => {
  it('keeps unseen issues a read stopping short didn’t reach, unconfirmed, and drops them on a complete read', () => {
    const earlier = read(opened(3, 3, '2026-12-13T10:00:00Z'))
    // Twenty newer issues opened since: the read of the newest twenty stops inside the window.
    const partialRead = read(opened(20, 40, '2026-12-13T11:00:00Z'), { total: 23 })
    const partial = shown(partialRead)?.partial
    expect(partial).toBe(true)
    const carried = carriedOver(earlier, [], partialRead, partial === true)
    const items = shown(partialRead, { carried })?.items ?? []
    expect(items).toHaveLength(23)
    expect(items.filter((item) => !item.confirmed).map((item) => item.number)).toEqual([3, 2, 1])
    const complete = read(opened(20, 40, '2026-12-13T11:00:00Z'))
    expect(carriedOver(earlier, carried, complete, shown(complete)?.partial === true)).toEqual([])
  })
})

describe('issuesAnswer', () => {
  it('keeps the account and a repository it couldn’t read as null, bodies cut to their excerpt', () => {
    const json = JSON.stringify({
      data: {
        viewer: { login: 'ada' },
        r0: null,
        r1: {
          nameWithOwner: 'acme/gears',
          viewerCanSeeIssueFields: true,
          issueFields: { pageInfo: { hasNextPage: false }, nodes: [] },
          issues: {
            totalCount: 1,
            nodes: [issueNode({ number: 1, createdAt: '2026-12-12T08:00:00Z' })]
          },
          secret: 'not asked for'
        }
      },
      errors: [{ type: 'NOT_FOUND' }]
    })
    const answer = issuesAnswer(json, 2)
    expect(answer?.viewer).toBe('ada')
    expect(answer?.repositories[0]).toBeNull()
    expect(JSON.stringify(answer?.repositories[1])).not.toMatch(/Second paragraph|secret/)
    expect(issuesAnswer('{"errors":[{"message":"Bad credentials"}]}', 2)).toBeNull()
  })
})

const answeredFor = (viewer: string) =>
  issuesAnswer(JSON.stringify({ data: { viewer: { login: viewer }, r0: null } }), 1)

describe('credentials written in issues', () => {
  const MARKER = 'H360FICTIONALMARKER'
  const WRITTEN = [
    `Authorization: Basic ${MARKER}`,
    `GH_TOKEN=${MARKER}`,
    `password="left ${MARKER}"`
  ]

  it('never reach a kept issue, in its title or excerpt, nor one read back from the cache', () => {
    const answer = issuesAnswer(
      JSON.stringify({
        data: {
          viewer: { login: 'ada' },
          r0: {
            nameWithOwner: 'acme/widgets',
            issues: {
              totalCount: WRITTEN.length,
              nodes: WRITTEN.map((text, index) => ({
                ...issueNode({ number: index + 1, createdAt: '2026-12-12T08:00:00Z' }),
                title: `Login fails ${text}`,
                body: `Set ${text} first.`
              }))
            }
          }
        }
      }),
      1
    )
    const repository = answer?.repositories[0]
    expect(repository).toBeTruthy()
    expect(JSON.stringify(repository)).not.toContain(MARKER)
    expect(JSON.stringify(repository)).toContain('GH_TOKEN=[redacted]')
    // A repository an earlier version cached with the text as written is made safe on reading.
    const cached = {
      nameWithOwner: 'acme/widgets',
      issues: {
        totalCount: 1,
        nodes: [{ number: 1, title: WRITTEN[1], excerpt: WRITTEN[2] }]
      }
    }
    expect(JSON.stringify(storedRepository(cached))).not.toContain(MARKER)
  })

  it('drop a login shaped like a credential: an opener without one makes the issues unknown, a viewer the answer', () => {
    const login = ['xoxp', MARKER].join('-')
    const repository = read([{ number: 1, createdAt: '2026-12-12T08:00:00Z', author: login }])
    expect(JSON.stringify(repository)).not.toContain(MARKER)
    expect(shown(repository)).toBeNull()
    // An ordinary opener is shown.
    const ordinary = read([{ number: 1, createdAt: '2026-12-12T08:00:00Z', author: 'lin' }])
    expect(shown(ordinary)?.items.map((item) => item.author)).toEqual(['lin'])
    expect(answeredFor(login)).toBeNull()
    expect(answeredFor('ada')?.viewer).toBe('ada')
  })

  it('never reach an issue’s details', () => {
    const json = JSON.stringify({
      data: {
        viewer: { login: 'ada' },
        repository: {
          issue: { body: WRITTEN.join('\n'), comments: { totalCount: 0, nodes: [] } }
        }
      }
    })
    expect(issueDetails(json, ACCOUNT)?.body).not.toContain(MARKER)
  })
})

/** An owned repository node as discovery answers it. */
const ownedNode = (name: string) => ({
  nameWithOwner: name,
  isFork: false,
  isArchived: false,
  hasIssuesEnabled: true,
  issues: { totalCount: 1 }
})

describe('ownedPage', () => {
  it('leaves out, and doesn’t count, a repository named like a credential', () => {
    const json = JSON.stringify({
      data: {
        viewer: {
          login: 'ada',
          repositories: {
            totalCount: 2,
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [ownedNode(`ada/ghp_${'x'.repeat(36)}`), ownedNode('ada/tool')]
          }
        }
      }
    })
    const page = ownedPage(json)
    expect(page?.total).toBe(1)
    expect(page?.repositories.map((each) => each.repository)).toEqual(['ada/tool'])
  })

  it('lists the account’s repositories with what decides whether their issues are read', () => {
    const json = JSON.stringify({
      data: {
        viewer: {
          login: 'ada',
          repositories: {
            totalCount: 101,
            pageInfo: { hasNextPage: true, endCursor: 'Y3Vyc29y' },
            nodes: [
              {
                id: 'R_kgDOfork',
                nameWithOwner: 'ada/fork',
                isFork: true,
                isArchived: false,
                hasIssuesEnabled: false,
                issues: { totalCount: 0 }
              }
            ]
          }
        }
      }
    })
    expect(ownedPage(json)).toEqual({
      viewer: 'ada',
      total: 101,
      next: 'Y3Vyc29y',
      repositories: [
        {
          repository: 'ada/fork',
          id: 'R_kgDOfork',
          fork: true,
          archived: false,
          issuesEnabled: false,
          openIssues: 0
        }
      ]
    })
    // An id shaped like a credential is never kept: the repository is listed without one.
    const credential = json.replace('R_kgDOfork', `ghp_${'x'.repeat(36)}`)
    expect(ownedPage(credential)?.repositories[0]?.id).toBeNull()
  })
})

describe('issueDetails', () => {
  it('keeps the whole body, past the queue’s cut, for the account that read it only', () => {
    const body = `${'a'.repeat(5000)} https://example.com/file?token=abc#x`
    const json = JSON.stringify({
      data: {
        viewer: { login: 'ada' },
        repository: { issue: { body, comments: { totalCount: 0, nodes: [] } } }
      }
    })
    const details = issueDetails(json, ACCOUNT)
    expect(details?.body).toBe(`${'a'.repeat(5000)} https://example.com/file`)
    expect(issueDetails(json, { host: 'github.com', login: 'kim' })).toBeNull()
  })
})
