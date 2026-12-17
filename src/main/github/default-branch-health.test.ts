import { describe, expect, it } from 'vitest'
import { healthAnswer, healthQuery, repositoryHealth, storedAnswer } from './default-branch-health'

const OID = 'a'.repeat(40)

const run = (name: string, conclusion: string | null, workflowRun: number | null = 7) => ({
  __typename: 'CheckRun',
  databaseId: 1,
  name,
  status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED',
  conclusion,
  checkSuite: { workflowRun: workflowRun === null ? null : { databaseId: workflowRun } }
})

const status = (context: string, state: string) => ({ __typename: 'StatusContext', context, state })

/** A repository as GitHub answers the health query, HEAD's rollup as given. */
function answered(
  rollup: { state: string; nodes: unknown[]; totalCount?: number } | null,
  changes: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    nameWithOwner: 'ada/tool',
    isArchived: false,
    hasIssuesEnabled: true,
    pullRequests: { totalCount: 2 },
    issues: { totalCount: 5 },
    defaultBranchRef: {
      name: 'main',
      target: {
        __typename: 'Commit',
        oid: OID,
        committedDate: '2026-12-12T08:00:00Z',
        statusCheckRollup:
          rollup === null
            ? null
            : {
                state: rollup.state,
                contexts: {
                  totalCount: rollup.totalCount ?? rollup.nodes.length,
                  nodes: rollup.nodes
                }
              }
      }
    },
    latestRelease: null,
    ...changes
  }
}

/** Read through the batch answer parser, as a refresh does. */
function read(repository: Record<string, unknown> | null) {
  const answer = healthAnswer(
    JSON.stringify({ data: { viewer: { login: 'ada' }, r0: repository } }),
    1
  )
  const [kept = null] = answer?.repositories ?? []
  return repositoryHealth(kept, 'ada/tool', 'github.com')
}

const verdict = (rollup: Parameters<typeof answered>[0]) =>
  read(answered(rollup))?.branch?.checks.state

/** GitHub's latest release, as given, read back. */
const release = (changes: Record<string, unknown>) =>
  read(
    answered(null, {
      latestRelease: {
        tagName: 'v1.2.0',
        name: 'Faster start',
        url: 'https://github.com/ada/tool/releases/tag/v1.2.0',
        publishedAt: '2026-12-01T10:00:00Z',
        isDraft: false,
        isPrerelease: false,
        ...changes
      }
    })
  )?.release ?? null

describe('repositoryHealth', () => {
  it('judges HEAD on its current rollup (the rules are in check-evidence.test)', () => {
    expect(
      verdict({ state: 'FAILURE', nodes: [run('build', 'FAILURE'), run('lint', 'SUCCESS')] })
    ).toBe('failing')
    expect(verdict({ state: 'ERROR', nodes: [status('ci/legacy', 'ERROR')] })).toBe('failing')
    // No checks at all says nothing about whether Actions is on: not a pass.
    expect(verdict(null)).toBe('none')
  })

  it('links a failure to its Actions run or the commit, never to a check provider', () => {
    const health = read(
      answered({
        state: 'FAILURE',
        nodes: [
          run('build', 'FAILURE', 9001),
          run('deploy', 'TIMED_OUT', null),
          status('ci/legacy', 'FAILURE'),
          run('lint', 'CANCELLED', 9002)
        ]
      })
    )
    expect(health?.branch).toMatchObject({
      name: 'main',
      url: `https://github.com/ada/tool/commit/${OID}`,
      checks: { state: 'failing', total: 4, partial: false, passed: 0 }
    })
    expect(health?.branch?.checks.problems).toEqual([
      {
        kind: 'actions',
        name: 'build',
        state: 'failed',
        url: 'https://github.com/ada/tool/actions/runs/9001',
        run: 9001
      },
      {
        kind: 'check',
        name: 'deploy',
        state: 'failed',
        url: `https://github.com/ada/tool/commit/${OID}`,
        run: null
      },
      {
        kind: 'status',
        name: 'ci/legacy',
        state: 'failed',
        url: `https://github.com/ada/tool/commit/${OID}`,
        run: null
      },
      {
        kind: 'actions',
        name: 'lint',
        state: 'cancelled',
        url: 'https://github.com/ada/tool/actions/runs/9002',
        run: 9002
      }
    ])
  })

  it('keeps the latest release only when published, stable and its link is the expected one', () => {
    expect(release({})).toEqual({
      tag: 'v1.2.0',
      name: 'Faster start',
      publishedAt: '2026-12-01T10:00:00.000Z',
      url: 'https://github.com/ada/tool/releases/tag/v1.2.0'
    })
    expect(release({ url: 'https://evil.example/ada/tool/releases/tag/v1.2.0' })?.url).toBeNull()
    expect(
      release({ url: 'https://github.com/ada/tool/releases/tag/v1.2.0?X-Amz-Signature=abc' })?.url
    ).toBeNull()
    expect(release({ tagName: 'v1/../../settings' })).toBeNull()
    expect(release({ publishedAt: 'Tuesday' })).toBeNull()
    expect(release({ isPrerelease: true })).toBeNull()
    expect(release({ isDraft: true })).toBeNull()
    expect(release({ publishedAt: null })).toBeNull()
    expect(release({ tagName: `ghp_${'x'.repeat(36)}` })).toBeNull()
  })

  it('reads a release’s date only when it is a real moment, whatever its offset', () => {
    expect(release({ publishedAt: '2026-12-01T12:30:00+02:30' })?.publishedAt).toBe(
      '2026-12-01T10:00:00.000Z'
    )
    expect(release({ publishedAt: '2026-02-30T01:00:00Z' })).toBeNull()
    expect(release({ publishedAt: '2026-12-01T24:00:00Z' })).toBeNull()
  })

  it('reads an empty repository, issues off, and refuses another repository or an unknown form', () => {
    expect(read(answered(null, { defaultBranchRef: null, hasIssuesEnabled: false }))).toMatchObject(
      {
        branch: null,
        issuesEnabled: false,
        openPullRequests: 2
      }
    )
    expect(read(answered(null, { nameWithOwner: 'ada/other' }))).toBeNull()
    expect(read(answered({ state: 'WEIRD', nodes: [] }))).toBeNull()
    expect(read(null)).toBeNull()
  })

  it('asks for every repository of a batch by variables only', () => {
    expect(healthQuery(2)).toMatch(
      /^query\(\$o0:String!,\$n0:String!,\$o1:String!,\$n1:String!\)\{viewer\{login\} r0:repository\(owner:\$o0,name:\$n0\)/
    )
  })
})

describe('credentials written in a release name', () => {
  const MARKER = 'H360FICTIONALMARKER'

  it('are redacted as read and when a stored answer is read back', () => {
    for (const text of [
      `Authorization: Basic ${MARKER}`,
      `GH_TOKEN=${MARKER}`,
      `password="left ${MARKER}"`
    ]) {
      expect(release({ name: `Rotate ${text}` })?.name).not.toContain(MARKER)
      const stored = answered(null, {
        latestRelease: {
          tagName: 'v1.2.0',
          name: text,
          url: 'https://github.com/ada/tool/releases/tag/v1.2.0',
          publishedAt: '2026-12-01T10:00:00Z',
          isDraft: false,
          isPrerelease: false
        }
      })
      expect(JSON.stringify(storedAnswer(stored, 'ada/tool', 'github.com'))).not.toContain(MARKER)
    }
    expect(release({ name: `Rotate GH_TOKEN=${MARKER}` })?.name).toBe('Rotate GH_TOKEN=[redacted]')
  })
})

const answeredFor = (login: string) =>
  healthAnswer(JSON.stringify({ data: { viewer: { login }, r0: null } }), 1)

describe('a viewer shaped like a credential', () => {
  it('makes no answer, while an ordinary one does', () => {
    expect(answeredFor(['xoxp', 'H360FICTIONALMARKER'].join('-'))).toBeNull()
    expect(answeredFor('ada')?.viewer).toBe('ada')
  })
})
