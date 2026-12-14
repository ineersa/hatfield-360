import { describe, expect, it } from 'vitest'
import { HEALTH_READ_LIMIT } from '../../shared/repository-health-api'
import { healthAnswer } from './default-branch-health'
import {
  accountKey,
  entryRead,
  healthFile,
  type HealthState,
  healthPruned,
  healthSource,
  healthStatesOf,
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

/** A state as the app saves it, read back from the file as it is on start. */
const saved = (state: HealthState): HealthState =>
  healthStatesOf(healthFile(new Map([[accountKey(ACCOUNT), state]]))).get(accountKey(ACCOUNT)) ??
  NO_HEALTH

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
    expect(
      healthStatesOf('{"accounts":[{"host":"github.com","login":"ada","entries":"nope"}]}')
    ).toEqual(new Map([[accountKey(ACCOUNT), NO_HEALTH]]))
  })
})

// Made-up markers standing for what must never be kept: a signed link, a raw error, unknown states.
const SIGNED = 'SENTINEL-SIGNED'
const RAW = 'SENTINEL-RAW'

/** A release as GitHub could answer it, read through the batch parser and stored. */
function storedRelease(latestRelease: Record<string, unknown>) {
  const answer = answered('SUCCESS')
  return entryRead({
    repository: 'ada/tool',
    before: undefined,
    answer: answer === null ? null : { ...answer, latestRelease },
    failed: null,
    host: ACCOUNT.host,
    now: NOW
  })
}

const STABLE = {
  tagName: 'v1.2.0',
  name: 'Faster start',
  publishedAt: '2026-12-01T10:00:00Z',
  isDraft: false,
  isPrerelease: false
}

/** The accounts read back from a cache file holding one under `login`, as it could be on disk. */
const logins = (login: string) => [
  ...healthStatesOf(
    JSON.stringify({ version: 1, accounts: [{ host: 'github.com', login, entries: {} }] })
  ).keys()
]

describe('the cache file', () => {
  it('reads back an account under a login gh confirms, managed ones too, and nothing else', () => {
    expect(logins('ada_acme')).toEqual(['github.com ada_acme'])
    expect(logins('ada-lovelace')).toEqual(['github.com ada-lovelace'])
    expect(logins('../ada')).toEqual([])
    expect(logins('ada lovelace')).toEqual([])
    expect(logins(['ghp', 'a'.repeat(36)].join('_'))).toEqual([])
  })

  it('stores only what was validated: no unsafe tag, unexpected link or raw state, before and after reload', () => {
    const signed = storedRelease({
      ...STABLE,
      url: `https://objects.example.com/v1.2.0?X-Amz-Signature=${SIGNED}`
    })
    const unsafeTag = storedRelease({
      ...STABLE,
      tagName: `v1/../${RAW}`,
      url: `https://github.com/ada/tool/releases/tag/v1/../${RAW}`
    })
    const fileOf = (entry: HealthState['entries'][string]) =>
      healthFile(
        new Map([
          [accountKey(ACCOUNT), { syncedAt: NOW, problem: null, entries: { 'ada/tool': entry } }]
        ])
      )
    const file = fileOf(signed)
    expect(file).not.toContain(SIGNED)
    expect(fileOf(unsafeTag)).not.toContain(RAW)
    expect(signed.answer?.['latestRelease']).toEqual({
      ...STABLE,
      url: null,
      publishedAt: '2026-12-01T10:00:00.000Z'
    })
    expect(unsafeTag.answer?.['latestRelease']).toBeNull()
    // Read back and written again, it is the same file.
    const reloaded = healthStatesOf(file)
    expect(healthFile(reloaded)).toBe(file)
    expect(shown(reloaded.get(accountKey(ACCOUNT)) ?? NO_HEALTH)).toEqual([
      { repository: 'ada/tool', readAt: NOW, state: 'passing', problem: null }
    ])
  })

  it('cleans a file written before: raw links, states and errors read back are dropped, the rest checked again', () => {
    const answer = answered('SUCCESS')
    const raw = JSON.stringify({
      version: 1,
      accounts: [
        {
          host: 'github.com',
          login: 'ada',
          syncedAt: NOW,
          problem: { kind: 'failed', message: `gh: ${RAW}` },
          entries: {
            'ada/tool': {
              repository: 'ada/tool',
              readAt: NOW,
              problem: `HTTP 401 ${RAW}`,
              answer: {
                ...answer,
                latestRelease: {
                  ...STABLE,
                  url: `https://github.com/ada/tool/releases/tag/v1.2.0?token=${SIGNED}`
                },
                defaultBranchRef: {
                  name: 'main',
                  target: {
                    __typename: 'Commit',
                    oid: 'b'.repeat(40),
                    committedDate: EARLIER,
                    statusCheckRollup: {
                      state: 'SUCCESS',
                      contexts: {
                        totalCount: 2,
                        nodes: [
                          {
                            __typename: 'CheckRun',
                            name: 'build',
                            status: 'COMPLETED',
                            conclusion: 'SUCCESS',
                            checkSuite: { workflowRun: null }
                          },
                          {
                            __typename: 'CheckRun',
                            name: 'lint',
                            status: 'COMPLETED',
                            conclusion: `${RAW}_STATE`,
                            checkSuite: { workflowRun: null }
                          }
                        ]
                      }
                    }
                  }
                }
              }
            }
          }
        },
        { host: 'evil.example', login: 'ada', syncedAt: NOW, problem: null, entries: {} }
      ]
    })
    const reloaded = healthStatesOf(raw)
    const file = healthFile(reloaded)
    expect(file).not.toContain(SIGNED)
    expect(file).not.toContain(RAW)
    expect([...reloaded.keys()]).toEqual([accountKey(ACCOUNT)])
    const state = reloaded.get(accountKey(ACCOUNT)) ?? NO_HEALTH
    expect(state.problem).toBeNull()
    // An unknown conclusion beside a pass contradicts the rollup's success: not a pass.
    expect(shown(state)).toEqual([
      { repository: 'ada/tool', readAt: NOW, state: 'unknown', problem: null }
    ])
    expect(healthSource(ACCOUNT, state, ['ada/tool']).entries[0]?.health?.release?.url).toBeNull()
  })
})
