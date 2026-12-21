import { describe, expect, it } from 'vitest'
import { attentionGroup } from '../../shared/github-attention'
import {
  attentionItems,
  confirmedAccounts,
  keptPage,
  knownHost,
  knownLogin,
  redactedText
} from './pull-request-attention'

const account = { host: 'github.com', login: 'ada' }
const NOW = Date.parse('2026-12-13T12:00:00Z')

const person = (login: string) => ({ __typename: 'User', login })
const bot = (login: string) => ({ __typename: 'Bot', login })
const comment = (databaseId: number, author: unknown, createdAt: string, body = 'A comment') => ({
  databaseId,
  author,
  body,
  createdAt
})
const review = (
  databaseId: number,
  author: unknown,
  state: string,
  submittedAt: string,
  body = ''
) => ({ databaseId, author, state, body, submittedAt })
const checkRun = (databaseId: number, conclusion: string) => ({
  __typename: 'CheckRun',
  databaseId,
  name: `check-${databaseId}`,
  conclusion
})

/** A search node shaped as `gh api graphql` returns it for the attention query. */
function pullRequest(fields: {
  number?: number
  repository?: string
  url?: string
  isDraft?: boolean
  reviewDecision?: string | null
  mergeable?: string
  committedDate?: string
  rollup?: unknown
  opinions?: unknown[]
  opinionsTotal?: number
  comments?: unknown[]
  reviews?: unknown[]
  threads?: unknown[][]
}) {
  const number = fields.number ?? 7
  const repository = fields.repository ?? 'acme/widgets'
  return {
    number,
    title: `Change ${number}`,
    url: fields.url ?? `https://github.com/${repository}/pull/${number}`,
    isDraft: fields.isDraft ?? false,
    createdAt: '2026-10-01T09:00:00Z',
    repository: { nameWithOwner: repository },
    reviewDecision: fields.reviewDecision ?? null,
    mergeable: fields.mergeable ?? 'MERGEABLE',
    commits: {
      nodes: [
        {
          commit: {
            oid: 'abc123',
            committedDate: fields.committedDate ?? '2026-12-10T09:00:00Z',
            statusCheckRollup:
              fields.rollup === undefined
                ? {
                    state: 'SUCCESS',
                    contexts: {
                      totalCount: 1,
                      nodes: [
                        {
                          __typename: 'CheckRun',
                          databaseId: 1,
                          name: 'test',
                          conclusion: 'SUCCESS'
                        }
                      ]
                    }
                  }
                : fields.rollup
          }
        }
      ]
    },
    latestOpinionatedReviews: {
      totalCount: fields.opinionsTotal ?? fields.opinions?.length ?? 0,
      nodes: fields.opinions ?? []
    },
    comments: { totalCount: fields.comments?.length ?? 0, nodes: fields.comments ?? [] },
    reviews: { totalCount: fields.reviews?.length ?? 0, nodes: fields.reviews ?? [] },
    reviewThreads: {
      totalCount: fields.threads?.length ?? 0,
      nodes: (fields.threads ?? []).map((nodes) => ({
        comments: { totalCount: nodes.length, nodes }
      }))
    }
  }
}

const page = (nodes: unknown[], options: { viewer?: string; total?: number } = {}) =>
  JSON.stringify({
    data: {
      viewer: { login: options.viewer ?? 'ada' },
      search: {
        issueCount: options.total ?? nodes.length,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes
      }
    }
  })

/** The one item of a page, with the group it is in at NOW. */
const only = (node: unknown) => {
  const read = attentionItems([page([node])], account)
  const item = read?.items[0]
  if (!item) throw new Error('No item read')
  return { ...item, group: attentionGroup(item, NOW) }
}

// Built here, so no token-shaped string sits in the repository.
const TOKEN = ['ghp', 'a'.repeat(30)].join('_')

describe('attentionItems', () => {
  it('keeps a current request for changes on the author even after they reply and push', () => {
    const item = only(
      pullRequest({
        reviewDecision: 'CHANGES_REQUESTED',
        committedDate: '2026-12-12T09:00:00Z',
        opinions: [{ databaseId: 41, state: 'CHANGES_REQUESTED', author: person('lin') }],
        reviews: [
          review(41, person('lin'), 'CHANGES_REQUESTED', '2026-12-11T09:00:00Z', 'Add a test')
        ],
        comments: [comment(5, person('ada'), '2026-12-12T10:00:00Z', 'Done, have a look')]
      })
    )
    expect(item).toMatchObject({
      group: 'needs-you',
      reason: 'changes-requested',
      changesRequestedBy: ['lin'],
      marks: { changeRequests: ['review:41'] }
    })
    // Nothing of theirs is newer than the author's reply: the row quotes the request.
    expect(item.quote?.id).toBe('review:41')
  })

  it('takes GitHub’s decision as a request for changes when the reviewer behind it wasn’t read', () => {
    // More reviewers than read: whoever requested changes is past them.
    const unnamed = only(
      pullRequest({
        reviewDecision: 'CHANGES_REQUESTED',
        opinionsTotal: 130,
        opinions: [{ databaseId: 42, state: 'APPROVED', author: person('kim') }]
      })
    )
    expect(unnamed).toMatchObject({
      group: 'needs-you',
      reason: 'changes-requested',
      changesRequestedBy: [],
      reviewsPartial: true,
      marks: { changeRequests: ['decision:changes-requested'] }
    })
    const noId = only(
      pullRequest({
        reviewDecision: 'CHANGES_REQUESTED',
        opinions: [{ databaseId: null, state: 'CHANGES_REQUESTED', author: person('lin') }]
      })
    )
    expect(noId).toMatchObject({
      reason: 'changes-requested',
      changesRequestedBy: ['lin'],
      reviewsPartial: false,
      marks: { changeRequests: ['reviewer:lin'] }
    })
  })

  it('does not count a request for changes its reviewer has since approved as a reply', () => {
    const item = only(
      pullRequest({
        reviewDecision: 'APPROVED',
        opinions: [{ databaseId: 44, state: 'APPROVED', author: person('lin') }],
        reviews: [
          review(43, person('lin'), 'CHANGES_REQUESTED', '2026-12-11T09:00:00Z', 'Rename it'),
          review(44, person('lin'), 'APPROVED', '2026-12-12T09:00:00Z')
        ]
      })
    )
    expect(item).toMatchObject({
      group: 'waiting',
      reason: 'approved',
      marks: { responseAt: null, changeRequests: [] }
    })
  })

  it('treats an inline comment from another person after the author’s last push as a new reply', () => {
    const item = only(
      pullRequest({
        comments: [comment(5, person('ada'), '2026-12-10T10:00:00Z')],
        threads: [[comment(90, person('lin'), '2026-12-12T08:00:00Z', 'Why this default?')]]
      })
    )
    expect(item).toMatchObject({
      group: 'needs-you',
      reason: 'new-reply',
      quote: { id: 'inline:90', actor: { login: 'lin', kind: 'human' }, source: 'inline' },
      marks: { responseAt: '2026-12-12T08:00:00Z' }
    })
  })

  it('does not count an approval, a bot or the author’s own comment as a reply waiting for them', () => {
    const item = only(
      pullRequest({
        reviewDecision: 'APPROVED',
        opinions: [{ databaseId: 42, state: 'APPROVED', author: person('lin') }],
        reviews: [review(42, person('lin'), 'APPROVED', '2026-12-12T09:00:00Z', 'Looks good')],
        comments: [
          comment(6, bot('codecov'), '2026-12-12T10:00:00Z', 'Coverage report'),
          comment(7, person('dependabot[bot]'), '2026-12-12T11:00:00Z', 'Bump'),
          comment(8, person('ada'), '2026-12-12T11:30:00Z', 'Thanks')
        ]
      })
    )
    expect(item).toMatchObject({
      group: 'waiting',
      reason: 'approved',
      approvedBy: ['lin'],
      marks: { responseAt: null }
    })
    expect(item.quote?.actor).toEqual({ login: 'ada', kind: 'self' })
  })

  it('names failing checks and marks them by run, and claims nothing it was not told', () => {
    const failing = only(
      pullRequest({
        rollup: {
          state: 'FAILURE',
          contexts: {
            totalCount: 60,
            nodes: [
              { __typename: 'CheckRun', databaseId: 11, name: 'lint', conclusion: 'FAILURE' },
              { __typename: 'CheckRun', databaseId: 12, name: 'unit', conclusion: null },
              {
                __typename: 'StatusContext',
                id: 'S1',
                context: 'ci/legacy',
                state: 'ERROR',
                createdAt: '2026-12-10T09:30:00Z'
              }
            ]
          }
        }
      })
    )
    expect(failing).toMatchObject({
      reason: 'checks-failing',
      checks: { state: 'failing', failing: ['lint', 'ci/legacy'], total: 60, partial: true },
      marks: { failingChecks: ['run:11', 'status:S1:2026-12-10T09:30:00Z'] }
    })
    const unknown = only(pullRequest({ rollup: null, mergeable: 'UNKNOWN' }))
    expect(unknown).toMatchObject({
      group: 'waiting',
      reason: 'awaiting-review',
      mergeable: 'unknown',
      checks: { state: 'none' },
      marks: { failingChecks: [], conflicting: false }
    })
  })

  it('treats a complete PR failure rollup explained by cancelled and skipped checks as cancelled, not failing', () => {
    const cancelledOnlyNodes = [
      ...Array.from({ length: 31 }, (_, i) => checkRun(i + 1, 'SUCCESS')),
      checkRun(32, 'SKIPPED'),
      checkRun(33, 'SKIPPED'),
      checkRun(34, 'CANCELLED')
    ]
    const clean = only(
      pullRequest({
        rollup: { state: 'FAILURE', contexts: { totalCount: 34, nodes: cancelledOnlyNodes } }
      })
    )
    expect(clean).toMatchObject({
      group: 'waiting',
      reason: 'awaiting-review',
      checks: { state: 'failing', verdict: 'cancelled', failing: [], total: 34, partial: false },
      marks: { failingChecks: [] }
    })

    // Independent reasons (conflicts, review requests) still keep the PR in Needs you without a failure mark.
    const conflicting = only(
      pullRequest({
        mergeable: 'CONFLICTING',
        rollup: { state: 'FAILURE', contexts: { totalCount: 34, nodes: cancelledOnlyNodes } }
      })
    )
    expect(conflicting).toMatchObject({
      group: 'needs-you',
      reason: 'conflicts',
      checks: { verdict: 'cancelled', failing: [] },
      marks: { failingChecks: [], conflicting: true }
    })

    // Real failures (timeouts or status errors) alongside a cancellation remain failing.
    const timedOut = only(
      pullRequest({
        rollup: {
          state: 'FAILURE',
          contexts: {
            totalCount: 3,
            nodes: [checkRun(1, 'SUCCESS'), checkRun(2, 'CANCELLED'), checkRun(3, 'TIMED_OUT')]
          }
        }
      })
    )
    expect(timedOut).toMatchObject({
      group: 'needs-you',
      reason: 'checks-failing',
      checks: { verdict: 'failing', failing: ['check-3'] },
      marks: { failingChecks: ['run:3'] }
    })

    const statusError = only(
      pullRequest({
        rollup: {
          state: 'ERROR',
          contexts: {
            totalCount: 2,
            nodes: [
              checkRun(1, 'CANCELLED'),
              {
                __typename: 'StatusContext',
                id: 'S2',
                context: 'ci/gate',
                state: 'ERROR',
                createdAt: '2026-12-10T09:30:00Z'
              }
            ]
          }
        }
      })
    )
    expect(statusError).toMatchObject({
      group: 'needs-you',
      reason: 'checks-failing',
      checks: { verdict: 'failing', failing: ['ci/gate'] },
      marks: { failingChecks: ['status:S2:2026-12-10T09:30:00Z'] }
    })

    // Incomplete or unexplained failure rollups remain conservative.
    const partial = only(
      pullRequest({
        rollup: {
          state: 'FAILURE',
          contexts: {
            totalCount: 60,
            nodes: [checkRun(1, 'SUCCESS'), checkRun(2, 'SKIPPED'), checkRun(3, 'CANCELLED')]
          }
        }
      })
    )
    expect(partial).toMatchObject({
      group: 'needs-you',
      reason: 'checks-failing',
      checks: { verdict: 'unknown', failing: [], total: 60, partial: true },
      marks: { failingChecks: ['head:abc123'] }
    })

    const actionRequired = only(
      pullRequest({
        rollup: {
          state: 'FAILURE',
          contexts: {
            totalCount: 2,
            nodes: [checkRun(1, 'CANCELLED'), checkRun(2, 'ACTION_REQUIRED')]
          }
        }
      })
    )
    expect(actionRequired).toMatchObject({
      group: 'needs-you',
      reason: 'checks-failing',
      checks: { verdict: 'unknown', failing: [] },
      marks: { failingChecks: ['head:abc123'] }
    })

    const withoutCancellation = only(
      pullRequest({
        rollup: {
          state: 'FAILURE',
          contexts: { totalCount: 2, nodes: [checkRun(1, 'SUCCESS'), checkRun(2, 'SKIPPED')] }
        }
      })
    )
    expect(withoutCancellation).toMatchObject({
      group: 'needs-you',
      reason: 'checks-failing',
      checks: { verdict: 'unknown', failing: [] },
      marks: { failingChecks: ['head:abc123'] }
    })
  })

  it('moves waiting work untouched for 14 days to Quiet, but never something that needs the author', () => {
    const old = { committedDate: '2026-11-01T09:00:00Z' }
    expect(only(pullRequest({ ...old, isDraft: true }))).toMatchObject({
      group: 'quiet',
      reason: 'draft'
    })
    expect(only(pullRequest({ ...old, mergeable: 'CONFLICTING' }))).toMatchObject({
      group: 'needs-you',
      reason: 'conflicts',
      marks: { conflicting: true }
    })
  })

  it('orders the queue by reason, then latest activity, whatever order GitHub listed it in', () => {
    const read = attentionItems(
      [
        page(
          [
            pullRequest({ number: 1 }),
            pullRequest({ number: 2, mergeable: 'CONFLICTING' }),
            pullRequest({
              number: 3,
              comments: [comment(9, person('lin'), '2026-12-11T09:00:00Z')]
            }),
            pullRequest({
              number: 4,
              mergeable: 'CONFLICTING',
              committedDate: '2026-12-12T09:00:00Z'
            })
          ],
          { total: 9 }
        )
      ],
      account
    )
    expect(read?.items.map((item) => item.number)).toEqual([3, 4, 2, 1])
    expect(read?.total).toBe(9)
  })

  it('reads nothing from pages answered for another login or linking off the account’s host', () => {
    expect(attentionItems([page([pullRequest({})], { viewer: 'lin' })], account)).toBe(null)
    expect(
      attentionItems(
        [page([pullRequest({ url: 'https://example.com/acme/widgets/pull/7' })])],
        account
      )
    ).toBe(null)
  })
})

describe('redactedText', () => {
  it('drops credentials and query strings from links and token-shaped words', () => {
    expect(
      redactedText(
        'See https://ada:hunter2@example.com/build?token=abc#frag and ' +
          '![log](https://files.example.com/a.png?X-Signature=1) with ' +
          // Built here, so no token-shaped string sits in the repository.
          TOKEN +
          '.'
      )
    ).toBe(
      'See https://example.com/build and ![log](https://files.example.com/a.png) with [redacted].'
    )
  })
})

describe('keptPage', () => {
  it('keeps only the fields the queue reads, with every text in them made safe', () => {
    const node = {
      ...pullRequest({
        rollup: {
          state: 'FAILURE',
          contexts: {
            totalCount: 2,
            nodes: [
              {
                __typename: 'CheckRun',
                databaseId: 11,
                name: `deploy ${TOKEN}`,
                conclusion: 'FAILURE',
                detailsUrl: 'https://ci.example.com/run/11?X-Amz-Signature=s3cr3t'
              },
              {
                __typename: 'StatusContext',
                id: 'S1',
                context: 'ci https://ada:hunter2@ci.example.com/x?sig=s3cr3t',
                state: 'ERROR',
                createdAt: '2026-12-10T09:30:00Z'
              }
            ]
          }
        },
        threads: [
          [
            {
              ...comment(
                90,
                { ...person('lin'), email: 'lin@example.com' },
                '2026-12-12T08:00:00Z'
              ),
              body: `Use ${TOKEN} from https://files.example.com/a.log?X-Amz-Signature=s3cr3t`
            }
          ]
        ]
      }),
      title: `Rotate ${TOKEN}`,
      bodyHTML: '<p>private description</p>'
    }
    const kept = keptPage(
      JSON.stringify({
        data: {
          viewer: { login: 'ada' },
          search: {
            issueCount: 1,
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [node]
          }
        },
        extensions: { cost: 'private' }
      })
    )
    expect(kept).not.toBe(null)
    for (const secret of [TOKEN, 'hunter2', 's3cr3t', 'lin@example.com', 'private'])
      expect(kept).not.toContain(secret)
    const item = attentionItems([kept ?? ''], account)?.items[0]
    expect(item).toMatchObject({
      title: 'Rotate [redacted]',
      checks: { failing: ['deploy [redacted]', 'ci https://ci.example.com/x'] },
      responses: [{ id: 'inline:90', body: 'Use [redacted] from https://files.example.com/a.log' }]
    })
  })
})

/** Not a secret: stands where a credential's value would be. */
const MARKER = 'H360FICTIONALMARKER'
/** Credentials written as a header, a variable and a quoted setting, around {@link MARKER}. */
const WRITTEN = [
  `Authorization: Basic ${MARKER}`,
  `GH_TOKEN=${MARKER}`,
  `password="left ${MARKER}"`
]

describe('credentials written as settings, variables or headers', () => {
  it('are redacted with their whole value before a text is cut, so no part of one is kept', () => {
    for (const text of WRITTEN) expect(redactedText(text)).not.toContain(MARKER)
    expect(redactedText(`GH_TOKEN=${MARKER}`, 12)).toBe('GH_TOKEN=[re')
  })

  it('never reach a kept page, written or read back: titles and responses are made safe', () => {
    const raw = page(
      WRITTEN.map((text, index) => ({
        ...pullRequest({
          number: index + 1,
          reviews: [review(30, person('lin'), 'COMMENTED', '2026-12-12T08:00:00Z', text)]
        }),
        title: `Deploy ${text}`
      }))
    )
    const kept = keptPage(raw)
    expect(kept).not.toBe(null)
    expect(kept).not.toContain(MARKER)
    // A page an earlier version stored is kept again on reading, to the same result.
    expect(keptPage(kept ?? '')).toBe(kept)
    expect(attentionItems([kept ?? ''], account)?.items.map((item) => item.title)).toEqual([
      'Deploy Authorization: [redacted]',
      'Deploy GH_TOKEN=[redacted]',
      'Deploy password=[redacted]'
    ])
  })

  it('drop, never rewrite, a link that holds one: the page reads as unknown, not as another link', () => {
    const kept = keptPage(
      page([
        pullRequest({ number: 1, url: `https://github.com/acme/widgets/pull/1?token=${MARKER}` }),
        pullRequest({ number: 2 })
      ])
    )
    expect(kept).not.toBe(null)
    expect(kept).not.toContain(MARKER)
    const parsed: unknown = JSON.parse(kept ?? 'null')
    expect(parsed).toMatchObject({
      data: {
        search: {
          nodes: [
            { number: 1, url: null },
            { number: 2, url: 'https://github.com/acme/widgets/pull/2' }
          ]
        }
      }
    })
    expect(attentionItems([kept ?? ''], account)).toBe(null)
  })
})

const commented = (author: string, typename = 'User') =>
  keptPage(
    page([
      pullRequest({
        comments: [
          comment(80, { __typename: typename, login: author }, '2026-12-12T08:00:00Z', 'Hi')
        ]
      })
    ])
  )
const actors = (kept: string | null) =>
  attentionItems([kept ?? ''], account)?.items[0]?.responses.map((each) => each.actor)

describe('an identity shaped like a credential', () => {
  // Built from fragments, so none sits in the repository as written.
  const login = ['xoxp', MARKER].join('-')

  it('is never a known login or host, nor an account gh confirms', () => {
    expect(knownLogin(login)).toBe(false)
    expect(knownHost(`${login}.ghe.com`)).toBe(false)
    expect(
      confirmedAccounts(
        status({
          'github.com': [entry(login, 'success')],
          'acme.ghe.com': [entry('ada', 'success')]
        })
      )
    ).toEqual([{ host: 'acme.ghe.com', login: 'ada' }])
    // Ordinary people, managed users and tenants stay known.
    expect(['lin', 'ada-b', 'ada_acme'].map(knownLogin)).toEqual([true, true, true])
    expect(['github.com', 'acme.ghe.com'].map(knownHost)).toEqual([true, true])
  })

  it('is dropped from an answer, never kept: an author or viewer without a login reads as unknown, not as someone', () => {
    const kept = commented(login)
    expect(kept).not.toBe(null)
    expect(kept).not.toContain(MARKER)
    expect(attentionItems([kept ?? ''], account)).toBe(null)
    const own = keptPage(page([pullRequest({})], { viewer: login }))
    expect(own).not.toContain(MARKER)
    expect(attentionItems([own ?? ''], { host: 'github.com', login })).toBe(null)
  })

  it('leaves ordinary people and bots as they are', () => {
    expect(actors(commented('lin'))).toEqual([{ login: 'lin', kind: 'human' }])
    expect(actors(commented('dependabot[bot]', 'Bot'))).toEqual([
      { login: 'dependabot[bot]', kind: 'bot' }
    ])
  })
})

describe('a repository named like a credential', () => {
  const unsafe = `acme/${TOKEN}`

  it('is never kept: its pull request is left out, the rest kept and the queue counted as incomplete', () => {
    const kept = keptPage(page([pullRequest({ repository: unsafe }), pullRequest({ number: 8 })]))
    expect(kept).not.toBe(null)
    expect(kept).not.toContain(TOKEN)
    const read = attentionItems([kept ?? ''], account)
    expect(read?.items.map((item) => item.key)).toEqual(['github.com/acme/widgets#8'])
    expect(read?.total).toBe(2)
  })

  it('is refused in a page read back that still holds it', () => {
    expect(attentionItems([page([pullRequest({ repository: unsafe })])], account)).toBe(null)
  })
})

const status = (hosts: Record<string, unknown[]>) => JSON.stringify({ hosts })
const entry = (login: string, state: string, active = true) => ({
  state,
  active,
  host: 'github.com',
  login,
  tokenSource: 'keyring',
  gitProtocol: 'ssh'
})

describe('confirmedAccounts', () => {
  it('takes the active account of each known host only when GitHub confirmed it', () => {
    expect(
      confirmedAccounts(
        status({
          'github.com': [entry('old', 'success', false), entry('ada', 'success')],
          'acme.ghe.com': [entry('ada-acme', 'error')],
          'git.example.com': [entry('eve', 'success')]
        })
      )
    ).toEqual([{ host: 'github.com', login: 'ada' }])
    // Offline or revoked, gh can't say whose account it holds: nothing cached for it shows.
    expect(confirmedAccounts(status({ 'github.com': [entry('ada', 'error')] }))).toHaveProperty(
      'failed'
    )
    expect(confirmedAccounts(status({}))).toEqual([])
    expect(confirmedAccounts('not json')).toHaveProperty('failed')
  })
})

const withIds = (ids: { id?: unknown; repositoryId?: unknown }) => ({
  ...pullRequest({}),
  ...('id' in ids ? { id: ids.id } : {}),
  repository: {
    nameWithOwner: 'acme/widgets',
    ...('repositoryId' in ids ? { id: ids.repositoryId } : {})
  }
})
/** The one item of a page as it is kept and read back. */
const readKept = (node: unknown) => {
  const kept = keptPage(page([node]))
  if (kept === null) throw new Error('Not kept')
  return attentionItems([kept], account)?.items[0]
}

describe('GitHub’s ids of a pull request and its repository', () => {
  it('are kept with the page and read back', () => {
    const item = readKept(withIds({ id: 'PR_kwDOAAbc', repositoryId: 'R_kgDOAAbc' }))
    expect(item).toMatchObject({ id: 'PR_kwDOAAbc', repositoryId: 'R_kgDOAAbc' })
  })

  it('are none in a page kept before they were read, or when shaped like a credential', () => {
    expect(readKept(withIds({}))).toMatchObject({ id: null, repositoryId: null })
    expect(readKept(withIds({ id: TOKEN, repositoryId: TOKEN }))).toMatchObject({
      id: null,
      repositoryId: null
    })
  })
})
