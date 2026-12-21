import { describe, expect, it } from 'vitest'
import { healthAnswer, repositoryHealth } from './default-branch-health'
import { attentionItems } from './pull-request-attention'

/** A check run as given: `null` while it runs. */
type Given = string | null

type Evidence = { rollup: string; checks: Given[]; total?: number } | null

/** The evidence on a default branch's HEAD, read through the batch answer parser. */
function headVerdict(evidence: Evidence): string | undefined {
  const statusCheckRollup =
    evidence === null
      ? null
      : {
          state: evidence.rollup,
          contexts: {
            totalCount: evidence.total ?? evidence.checks.length,
            nodes: evidence.checks.map((conclusion, index) => ({
              __typename: 'CheckRun',
              name: `check ${index}`,
              status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED',
              conclusion,
              checkSuite: { workflowRun: { databaseId: index + 1 } }
            }))
          }
        }
  const repository = {
    nameWithOwner: 'ada/tool',
    isArchived: false,
    hasIssuesEnabled: true,
    pullRequests: { totalCount: 0 },
    issues: { totalCount: 0 },
    defaultBranchRef: {
      name: 'main',
      target: {
        __typename: 'Commit',
        oid: 'a'.repeat(40),
        committedDate: '2026-12-12T08:00:00Z',
        statusCheckRollup
      }
    },
    latestRelease: null
  }
  const answer = healthAnswer(
    JSON.stringify({ data: { viewer: { login: 'ada' }, r0: repository } }),
    1
  )
  return repositoryHealth(answer?.repositories[0], 'ada/tool', 'github.com')?.branch?.checks.state
}

/** The same evidence on a pull request's head commit, read through the queue's page parser. */
function pullRequestChecks(evidence: Evidence) {
  const statusCheckRollup =
    evidence === null
      ? null
      : {
          state: evidence.rollup,
          contexts: {
            totalCount: evidence.total ?? evidence.checks.length,
            nodes: evidence.checks.map((conclusion, index) => ({
              __typename: 'CheckRun',
              databaseId: index + 1,
              name: `check ${index}`,
              conclusion
            }))
          }
        }
  const node = {
    number: 7,
    title: 'Change 7',
    url: 'https://github.com/acme/widgets/pull/7',
    isDraft: false,
    createdAt: '2026-10-01T09:00:00Z',
    repository: { nameWithOwner: 'acme/widgets' },
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    commits: {
      nodes: [
        { commit: { oid: 'abc123', committedDate: '2026-12-10T09:00:00Z', statusCheckRollup } }
      ]
    },
    latestOpinionatedReviews: { totalCount: 0, nodes: [] },
    comments: { totalCount: 0, nodes: [] },
    reviews: { totalCount: 0, nodes: [] },
    reviewThreads: { totalCount: 0, nodes: [] }
  }
  const page = JSON.stringify({
    data: {
      viewer: { login: 'ada' },
      search: { issueCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node] }
    }
  })
  const item = attentionItems([page], { host: 'github.com', login: 'ada' })?.items[0]
  return item?.kind === 'pull-request' ? item.checks : null
}

describe('check evidence', () => {
  it('judges a default branch and a pull request by the same rules, from what each parser read', () => {
    const cases: [Evidence, string][] = [
      [null, 'none'],
      [{ rollup: 'FAILURE', checks: ['FAILURE', 'SUCCESS'] }, 'failing'],
      [{ rollup: 'SUCCESS', checks: ['SUCCESS', 'SKIPPED'] }, 'passing'],
      [{ rollup: 'PENDING', checks: [null, 'SUCCESS'] }, 'running'],
      [{ rollup: 'FAILURE', checks: ['CANCELLED', 'SUCCESS'] }, 'cancelled'],
      // Past the checks read, a failure may hide.
      [{ rollup: 'FAILURE', checks: ['CANCELLED'], total: 80 }, 'unknown'],
      [{ rollup: 'SUCCESS', checks: ['SKIPPED', 'NEUTRAL'] }, 'skipped'],
      [{ rollup: 'SUCCESS', checks: ['SKIPPED'], total: 70 }, 'unknown'],
      // A pass among the checks read says nothing of those past them.
      [{ rollup: 'SUCCESS', checks: ['SUCCESS'], total: 70 }, 'unknown'],
      // A failure read stands, whatever wasn't read.
      [{ rollup: 'FAILURE', checks: ['FAILURE'], total: 70 }, 'failing'],
      // Contradicts the rollup: neither a pass nor a failure.
      [{ rollup: 'SUCCESS', checks: ['SUCCESS', 'CANCELLED'] }, 'unknown'],
      // Waits on someone: not a failure.
      [{ rollup: 'FAILURE', checks: ['ACTION_REQUIRED'] }, 'unknown']
    ]
    for (const [evidence, expected] of cases) {
      expect([headVerdict(evidence), pullRequestChecks(evidence)?.verdict]).toEqual([
        expected,
        expected
      ])
    }
  })

  it('keeps skipped beside cancelled unknown on a default branch, but cancelled on a pull request', () => {
    const mixed: Evidence = { rollup: 'FAILURE', checks: ['CANCELLED', 'SKIPPED', 'SUCCESS'] }
    expect(headVerdict(mixed)).toBe('unknown')
    expect(pullRequestChecks(mixed)?.verdict).toBe('cancelled')
  })

  it('leaves the queue’s failing checks as they were: a check waiting on an action isn’t one', () => {
    expect(
      pullRequestChecks({ rollup: 'FAILURE', checks: ['ACTION_REQUIRED', 'TIMED_OUT'] })
    ).toMatchObject({ state: 'failing', failing: ['check 1'], verdict: 'failing' })
  })
})
