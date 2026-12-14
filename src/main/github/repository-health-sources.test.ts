import { describe, expect, it } from 'vitest'
import { HEALTH_READ_LIMIT } from '../../shared/repository-health-api'
import { healthAnswer } from './default-branch-health'
import {
  entryRead,
  type HealthState,
  healthPruned,
  healthSource,
  healthStateOf,
  NO_HEALTH
} from './repository-health-sources'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const EARLIER = '2026-12-12T10:00:00Z'
const NOW = '2026-12-13T12:00:00Z'

/** `ada/tool` answered as GitHub would, HEAD's checks as given, through the batch parser. */
function answered(rollup: string | null): Record<string, unknown> | null {
  const json = JSON.stringify({
    data: {
      viewer: { login: 'ada' },
      r0: {
        nameWithOwner: 'ada/tool',
        isArchived: false,
        hasIssuesEnabled: true,
        pullRequests: { totalCount: 0 },
        issues: { totalCount: 0 },
        defaultBranchRef: {
          name: 'main',
          target: {
            __typename: 'Commit',
            oid: 'b'.repeat(40),
            committedDate: EARLIER,
            statusCheckRollup:
              rollup === null
                ? null
                : {
                    state: rollup,
                    contexts: {
                      totalCount: 1,
                      nodes: [
                        {
                          __typename: 'CheckRun',
                          databaseId: 1,
                          name: 'build',
                          status: 'COMPLETED',
                          conclusion: rollup,
                          checkSuite: { workflowRun: { databaseId: 3 } }
                        }
                      ]
                    }
                  }
          }
        },
        latestRelease: null
      }
    }
  })
  return healthAnswer(json, 1)?.repositories[0] ?? null
}

/** A state as the app saves it, read back as it is on start. */
const saved = (state: HealthState): HealthState => healthStateOf(JSON.parse(JSON.stringify(state)))

const failingBefore = saved({
  syncedAt: EARLIER,
  problem: null,
  entries: {
    'ada/tool': entryRead({
      repository: 'ada/tool',
      before: undefined,
      answer: answered('FAILURE'),
      failed: null,
      host: ACCOUNT.host,
      now: EARLIER
    })
  }
})

const shown = (state: HealthState, targets: string[] = ['ada/tool']) =>
  healthSource(ACCOUNT, state, targets).entries.map((entry) => ({
    repository: entry.repository,
    readAt: entry.readAt,
    state: entry.health?.branch?.checks.state ?? null,
    problem: entry.problem
  }))

describe('default branches across reads', () => {
  it('keeps the earlier read, with why, when the latest couldn’t read a repository', () => {
    for (const [answer, failed] of [
      [null, 'GitHub could not be reached.'],
      [null, null],
      [{ ...answered('SUCCESS'), nameWithOwner: 'ada/renamed' }, null]
    ] as const) {
      const entry = entryRead({
        repository: 'ada/tool',
        before: failingBefore.entries['ada/tool'],
        answer,
        failed,
        host: ACCOUNT.host,
        now: NOW
      })
      const [read] = shown(saved({ ...failingBefore, entries: { 'ada/tool': entry } }))
      expect(read?.readAt).toBe(EARLIER)
      expect(read?.state).toBe('failing')
      expect(read?.problem).not.toBeNull()
    }
  })

  it('replaces a failure with the latest read: an old run never alerts', () => {
    const entry = entryRead({
      repository: 'ada/tool',
      before: failingBefore.entries['ada/tool'],
      answer: answered('SUCCESS'),
      failed: null,
      host: ACCOUNT.host,
      now: NOW
    })
    expect(shown(saved({ ...failingBefore, entries: { 'ada/tool': entry } }))).toEqual([
      { repository: 'ada/tool', readAt: NOW, state: 'passing', problem: null }
    ])
  })

  it('shows only the repositories owned or pinned now, says which are past the limit', () => {
    const many = Array.from({ length: HEALTH_READ_LIMIT + 2 }, (_, index) => `ada/r${index}`)
    const source = healthSource(ACCOUNT, failingBefore, many)
    expect(source.unread).toBe(2)
    expect(source.entries.at(-1)?.problem).toMatch(/at most/)
    expect(source.entries[0]?.problem).toBeNull()
    expect(shown(failingBefore, [])).toEqual([])
    expect(healthPruned(failingBefore, ['ada/other']).entries).toEqual({})
  })

  it('drops a saved entry named like a credential, or damaged', () => {
    const token = `ada/ghp_${'x'.repeat(36)}`
    const tainted = saved({
      ...NO_HEALTH,
      entries: {
        ...failingBefore.entries,
        [token]: { repository: token, readAt: EARLIER, answer: null, problem: null }
      }
    })
    expect(Object.keys(tainted.entries)).toEqual(['ada/tool'])
    expect(healthStateOf({ entries: 'nope' })).toEqual(NO_HEALTH)
  })
})
