import { describe, expect, it } from 'vitest'
import { HEALTH_READ_LIMIT } from '../../shared/repository-health-api'
import { dependabotAnswer, dependabotSource, keptSnoozes, prunedAlerts } from './dependabot-alerts'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const CREATED = '2026-12-01T08:00:00Z'

/** An open alert as GitHub's GraphQL API answers it; every name and version is made up. */
function node(
  number: number,
  fields: {
    severity?: string
    name?: string
    ecosystem?: string
    patched?: string | null
    range?: string
    summary?: string
  } = {}
): Record<string, unknown> {
  return {
    number,
    createdAt: CREATED,
    dependencyScope: 'RUNTIME',
    dependencyRelationship: 'TRANSITIVE',
    vulnerableManifestPath: 'pnpm-lock.yaml',
    securityVulnerability: {
      package: { ecosystem: fields.ecosystem ?? 'NPM', name: fields.name ?? 'left-pad-sample' },
      severity: fields.severity ?? 'HIGH',
      vulnerableVersionRange: fields.range ?? '< 2.0.1',
      firstPatchedVersion:
        fields.patched === null ? null : { identifier: fields.patched ?? '2.0.1' },
      advisory: {
        ghsaId: `GHSA-aaaa-bbbb-${String(number).padStart(4, '0')}`,
        summary: fields.summary ?? 'Sample'
      }
    }
  }
}

/** `ada/tool` answered with the alerts flag and the alerts' connection as given. */
function answer({
  enabled = true,
  alerts,
  errors,
  viewer = 'ada',
  name = 'ada/tool'
}: {
  enabled?: boolean | null
  alerts: { totalCount: number; nodes: unknown[] } | null
  errors?: unknown[]
  viewer?: string
  name?: string
}): string {
  return JSON.stringify({
    data: {
      viewer: { login: viewer },
      m0: enabled === null ? null : { nameWithOwner: name, hasVulnerabilityAlertsEnabled: enabled },
      a0: { nameWithOwner: name, vulnerabilityAlerts: alerts }
    },
    ...(errors === undefined ? {} : { errors })
  })
}

const readOne = (json: string) =>
  dependabotAnswer(json, ['ada/tool'], 'github.com')?.repositories[0]

/** The alert read with this package name, range and manifest. */
const kept = (name: string, range: string, manifest: string) =>
  readOne(
    answer({
      alerts: {
        totalCount: 1,
        nodes: [{ ...node(1, { name, range }), vulnerableManifestPath: manifest }]
      }
    })
  )?.alerts[0]

describe('dependabotAnswer', () => {
  it('keeps every open alert of a complete read, most severe first, with a link the app builds', () => {
    const read = readOne(
      answer({
        alerts: {
          totalCount: 2,
          nodes: [node(4, { severity: 'LOW' }), node(7, { severity: 'CRITICAL' })]
        }
      })
    )
    expect(read?.coverage).toBe('checked')
    expect(read?.total).toBe(2)
    expect(read?.alerts.map((each) => [each.number, each.severity])).toEqual([
      [7, 'critical'],
      [4, 'low']
    ])
    expect(read?.alerts[0]).toEqual({
      number: 7,
      advisory: 'GHSA-aaaa-bbbb-0007',
      summary: 'Sample',
      severity: 'critical',
      ecosystem: 'NPM',
      package: 'left-pad-sample',
      manifest: 'pnpm-lock.yaml',
      scope: 'runtime',
      relationship: 'transitive',
      vulnerableRange: '< 2.0.1',
      firstPatched: '2.0.1',
      unshown: [],
      createdAt: '2026-12-01T08:00:00.000Z',
      url: 'https://github.com/ada/tool/security/dependabot/7'
    })
  })

  it('confirms zero only when alerts are on and the read is complete and clean', () => {
    const empty = { totalCount: 0, nodes: [] }
    expect(readOne(answer({ alerts: empty }))).toMatchObject({ coverage: 'checked', total: 0 })
    // The flag couldn't be read: an empty list is no evidence of zero.
    expect(readOne(answer({ enabled: null, alerts: empty }))?.coverage).toBe('unavailable')
    expect(readOne(answer({ enabled: false, alerts: empty }))).toMatchObject({
      coverage: 'not-enabled',
      total: null
    })
    expect(
      readOne(
        answer({
          alerts: empty,
          errors: [{ type: 'INTERNAL', path: ['a0', 'vulnerabilityAlerts'] }]
        })
      )?.coverage
    ).toBe('unavailable')
  })

  it('says no access only when GitHub refuses the alerts themselves', () => {
    const refused = [{ type: 'FORBIDDEN', path: ['a0', 'vulnerabilityAlerts'], message: 'x' }]
    expect(readOne(answer({ enabled: null, alerts: null, errors: refused }))?.coverage).toBe(
      'no-access'
    )
    // Refused elsewhere, or failed some other way: nothing certain.
    expect(
      readOne(
        answer({ enabled: null, alerts: null, errors: [{ type: 'FORBIDDEN', path: ['m0'] }] })
      )?.coverage
    ).toBe('unavailable')
    expect(
      readOne(
        answer({
          alerts: null,
          errors: [{ type: 'NOT_FOUND', path: ['a0', 'vulnerabilityAlerts'] }]
        })
      )?.coverage
    ).toBe('unavailable')
  })

  it('keeps alerts read when the flag can’t be read, and never calls an incomplete read complete', () => {
    expect(
      readOne(answer({ enabled: null, alerts: { totalCount: 1, nodes: [node(1)] } }))?.coverage
    ).toBe('checked')
    // More open than read.
    expect(readOne(answer({ alerts: { totalCount: 150, nodes: [node(1)] } }))).toMatchObject({
      coverage: 'partial',
      total: 150
    })
    // An alert in a form the app doesn't show, a duplicate, or an error on the alerts.
    const broken = readOne(answer({ alerts: { totalCount: 2, nodes: [node(1), { number: 2 }] } }))
    expect(broken?.coverage).toBe('partial')
    expect(broken?.alerts.map((each) => each.number)).toEqual([1])
    const twice = readOne(answer({ alerts: { totalCount: 2, nodes: [node(3), node(3)] } }))
    expect(twice?.coverage).toBe('partial')
    expect(twice?.alerts).toHaveLength(1)
    expect(
      readOne(
        answer({
          alerts: { totalCount: 1, nodes: [node(1)] },
          errors: [{ type: 'INTERNAL', path: ['a0', 'vulnerabilityAlerts', 'nodes', 0] }]
        })
      )?.coverage
    ).toBe('partial')
    // Alerts shown while GitHub says they are off contradict each other.
    expect(
      readOne(answer({ enabled: false, alerts: { totalCount: 1, nodes: [node(1)] } }))?.coverage
    ).toBe('partial')
  })

  it('drops an alert whose package is shaped like a credential, and fields not safe to show', () => {
    const token = `ghp_${'a'.repeat(36)}`
    const unsafe = node(2, {
      range: '< 2.0.1\u202e',
      summary: `Leaks ${token} via https://example.test/a?sig=abc`
    })
    const read = readOne(
      answer({ alerts: { totalCount: 2, nodes: [node(1, { name: token }), unsafe] } })
    )
    expect(read?.coverage).toBe('partial')
    expect(read?.alerts).toHaveLength(1)
    expect(read?.alerts[0]).toMatchObject({
      number: 2,
      vulnerableRange: null,
      summary: 'Leaks [redacted] via [link]'
    })
  })

  it('hides credentials written as settings or headers, and drops fields carrying them or links', () => {
    // Made-up sentinels in the shapes of credentials; none is a real one.
    const read = readOne(
      answer({
        alerts: {
          totalCount: 3,
          nodes: [
            node(1, {
              summary: 'Set GH_TOKEN=sentinelvalue then send Authorization: Basic c2VudGluZWw6eA=='
            }),
            {
              ...node(2, { range: 'GH_TOKEN=sentinelvalue', patched: 'token=sentinelvalue' }),
              vulnerableManifestPath: 'https://example.test/lock?X-Amz-Signature=sentinel'
            },
            node(3, { name: 'https://example.test/pkg?sig=sentinel' })
          ]
        }
      })
    )
    expect(read?.coverage).toBe('partial')
    expect(read?.alerts.map((each) => each.number)).toEqual([1, 2])
    expect(read?.alerts[0]?.summary).toBe(
      'Set GH_TOKEN=[redacted] then send Authorization: [redacted]'
    )
    expect(read?.alerts[1]).toMatchObject({
      vulnerableRange: null,
      firstPatched: null,
      manifest: null
    })
  })

  it('tells a patch, range or manifest stated in a form not shown from one GitHub left out', () => {
    const { vulnerableManifestPath: _, ...unstated } = node(5)
    const vulnerability = unstated['securityVulnerability']
    const read = readOne(
      answer({
        alerts: {
          totalCount: 5,
          nodes: [
            node(1, { patched: '2.0.1\u202e' }),
            { ...node(2, { patched: null }), vulnerableManifestPath: null },
            { ...node(3, { range: '< 1.0\u202e' }), vulnerableManifestPath: '../outside/go.mod' },
            // Blank says nothing, and is never grouped with a range GitHub left out.
            { ...node(4, { range: ' ', patched: '  ' }), vulnerableManifestPath: ' ' },
            {
              ...unstated,
              securityVulnerability:
                typeof vulnerability === 'object' && vulnerability !== null
                  ? { ...vulnerability, vulnerableVersionRange: null, firstPatchedVersion: null }
                  : vulnerability
            }
          ]
        }
      })
    )
    expect(
      read?.alerts
        .map(({ number, manifest, vulnerableRange, firstPatched, unshown }) => ({
          number,
          manifest,
          vulnerableRange,
          firstPatched,
          unshown
        }))
        .toSorted((a, b) => a.number - b.number)
    ).toEqual([
      {
        number: 1,
        manifest: 'pnpm-lock.yaml',
        vulnerableRange: '< 2.0.1',
        firstPatched: null,
        unshown: ['firstPatched']
      },
      { number: 2, manifest: null, vulnerableRange: '< 2.0.1', firstPatched: null, unshown: [] },
      {
        number: 3,
        manifest: null,
        vulnerableRange: null,
        firstPatched: '2.0.1',
        unshown: ['manifest', 'vulnerableRange']
      },
      {
        number: 4,
        manifest: null,
        vulnerableRange: null,
        firstPatched: null,
        unshown: ['manifest', 'vulnerableRange', 'firstPatched']
      },
      { number: 5, manifest: null, vulnerableRange: null, firstPatched: null, unshown: [] }
    ])
  })

  it('keeps scoped and namespaced package names, version ranges and relative manifest paths', () => {
    expect(
      kept(
        '@sample-scope/sample-pkg',
        '>= 4.3.0, < 4.3.5',
        'services/api-gateway-v2/package-lock.json'
      )
    ).toMatchObject({
      package: '@sample-scope/sample-pkg',
      vulnerableRange: '>= 4.3.0, < 4.3.5',
      manifest: 'services/api-gateway-v2/package-lock.json'
    })
    expect(kept('example.test/sample/module', '< 1.2.3', 'go.mod')?.package).toBe(
      'example.test/sample/module'
    )
    expect(kept('org.sample:sample-core', '= 2.0.0', 'pom.xml')?.package).toBe(
      'org.sample:sample-core'
    )
    // A path climbing out of the repository isn't one.
    expect(kept('sample', '< 1', '../outside/package.json')?.manifest).toBeNull()
  })

  it('reads a repository GitHub answered under another name as unavailable', () => {
    expect(
      readOne(answer({ name: 'ada/other', alerts: { totalCount: 1, nodes: [node(1)] } }))?.coverage
    ).toBe('unavailable')
  })

  it('isn’t an answer for a viewer shaped like a credential', () => {
    const viewer = ['xoxp', 'H360FICTIONALMARKER'].join('-')
    expect(
      dependabotAnswer(answer({ viewer, alerts: null }), ['ada/tool'], 'github.com')
    ).toBeNull()
  })

  it('names who GitHub answered for, and isn’t an answer without one', () => {
    expect(
      dependabotAnswer(answer({ viewer: 'eve', alerts: null }), ['ada/tool'], 'github.com')?.viewer
    ).toBe('eve')
    expect(
      dependabotAnswer('{"errors":[{"type":"RATE_LIMITED"}]}', ['ada/tool'], 'github.com')
    ).toBeNull()
    expect(dependabotAnswer('not json', ['ada/tool'], 'github.com')).toBeNull()
  })
})

describe('dependabotSource', () => {
  const read = readOne(answer({ alerts: { totalCount: 1, nodes: [node(1)] } }))
  if (read === undefined) throw new Error('unreadable sample')
  const state = {
    syncedAt: '2026-12-15T10:00:00.000Z',
    problem: null,
    repositories: new Map([['ada/tool', read]])
  }

  it('shows only repositories tracked now, and those not read yet as unread', () => {
    const source = dependabotSource(ACCOUNT, state, ['ada/new', 'ADA/Tool'], {})
    expect(source.repositories.map((each) => [each.repository, each.coverage])).toEqual([
      ['ada/new', 'unread'],
      ['ada/tool', 'checked']
    ])
    // Unpinned: gone, whatever was read.
    expect(dependabotSource(ACCOUNT, state, ['ada/new'], {}).repositories).toHaveLength(1)
  })

  it('marks what a failed refresh didn’t reach unavailable, and what is past the limit skipped', () => {
    const failed = { ...state, problem: { kind: 'rate-limited' as const } }
    expect(dependabotSource(ACCOUNT, failed, ['ada/new'], {}).repositories[0]?.coverage).toBe(
      'unavailable'
    )
    const many = [
      ...Array.from({ length: HEALTH_READ_LIMIT }, (_, index) => `ada/r${index}`),
      'ada/tool'
    ]
    expect(dependabotSource(ACCOUNT, state, many, {}).repositories.at(-1)).toMatchObject({
      coverage: 'skipped',
      alerts: []
    })
  })
})

describe('what is kept of an account', () => {
  const read = readOne(answer({ alerts: { totalCount: 2, nodes: [node(1), node(2)] } }))
  if (read === undefined) throw new Error('unreadable sample')
  const state = {
    syncedAt: '2026-12-15T10:00:00.000Z',
    problem: null,
    repositories: new Map([['ada/tool', read]])
  }
  const NOW = Date.parse('2026-12-15T12:00:00Z')
  const until = '2026-12-16T09:00:00.000Z'
  const snoozes = {
    'ada/tool#1': { until, advisory: 'GHSA-aaaa-bbbb-0001', severity: 'high' as const },
    // Another advisory under the number, ended, or of an alert not read.
    'ada/tool#2': { until, advisory: 'GHSA-zzzz-zzzz-zzzz', severity: 'high' as const },
    'ada/tool#3': { until, advisory: 'GHSA-aaaa-bbbb-0003', severity: 'high' as const }
  }

  it('keeps snoozes only of alerts the latest read shows, with the same advisory, not ended', () => {
    expect(Object.keys(keptSnoozes(snoozes, state, NOW))).toEqual(['ada/tool#1'])
    expect(keptSnoozes(snoozes, state, Date.parse(until))).toEqual({})
  })

  it('forgets an unpinned repository with its snoozes, so pinning it again shows nothing until read', () => {
    const unpinned = prunedAlerts(state, ['ada/other'])
    expect(unpinned?.repositories.size).toBe(0)
    expect(keptSnoozes(snoozes, unpinned, NOW)).toEqual({})
    const repinned = dependabotSource(ACCOUNT, unpinned, ['ada/tool'], {})
    expect(repinned.repositories).toEqual([
      { repository: 'ada/tool', id: null, coverage: 'unread', total: null, alerts: [] }
    ])
  })
})
