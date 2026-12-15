import { describe, expect, it } from 'vitest'
import type { DependabotAlert, DependabotSnooze, DependabotSource } from './dependabot-api'
import { agreed, dependabotGroups, patchesListed, severityCounts } from './dependabot-groups'

const NOW = Date.parse('2026-12-15T12:00:00Z')
const TOMORROW = '2026-12-16T09:00:00.000Z'

/** An alert as main sends it; names, versions and advisories are made up. */
function alert(
  number: number,
  fields: Partial<
    Pick<DependabotAlert, 'severity' | 'ecosystem' | 'package' | 'firstPatched' | 'relationship'>
  > = {}
): DependabotAlert {
  return {
    number,
    advisory: `GHSA-aaaa-bbbb-${String(number).padStart(4, '0')}`,
    summary: 'Sample',
    severity: fields.severity ?? 'high',
    ecosystem: fields.ecosystem ?? 'NPM',
    package: fields.package ?? 'sample-a',
    manifest: 'pnpm-lock.yaml',
    scope: null,
    relationship: fields.relationship === undefined ? 'transitive' : fields.relationship,
    vulnerableRange: '< 2.0.0',
    firstPatched: fields.firstPatched === undefined ? '2.0.0' : fields.firstPatched,
    createdAt: '2026-12-01T08:00:00.000Z',
    url: `https://github.com/ada/tool/security/dependabot/${number}`
  }
}

function source(
  repositories: { repository: string; alerts: DependabotAlert[] }[],
  snoozes: Record<string, DependabotSnooze> = {},
  login = 'ada'
): DependabotSource {
  return {
    account: { host: 'github.com', login },
    syncedAt: '2026-12-15T11:59:00.000Z',
    problem: null,
    repositories: repositories.map(({ repository, alerts }) => ({
      repository,
      coverage: 'checked',
      total: alerts.length,
      alerts
    })),
    snoozes
  }
}

const ALL = { kind: 'all' } as const

const snooze = (severity: DependabotSnooze['severity'], until = TOMORROW): DependabotSnooze => ({
  until,
  advisory: 'GHSA-aaaa-bbbb-0001',
  severity
})
const shown = (alerts: DependabotAlert[], snoozes: Record<string, DependabotSnooze>) =>
  dependabotGroups([source([{ repository: 'ada/Tool', alerts }], snoozes)], ALL, '', [], NOW)[0]

describe('dependabotGroups', () => {
  it('groups by ecosystem and package, most severe first, repositories with the most severe first', () => {
    const groups = dependabotGroups(
      [
        source([
          { repository: 'ada/low', alerts: [alert(1, { severity: 'low' })] },
          {
            repository: 'ada/tool',
            alerts: [
              alert(1, { package: 'sample-a', severity: 'moderate' }),
              alert(2, { package: 'sample-a', severity: 'critical' }),
              alert(3, { package: 'sample-b' }),
              // The same name in another ecosystem is another dependency.
              alert(4, { package: 'sample-a', ecosystem: 'PIP', severity: 'low' })
            ]
          }
        ])
      ],
      ALL,
      '',
      [],
      NOW
    )
    expect(groups.map((each) => each.repository)).toEqual(['ada/tool', 'ada/low'])
    const [tool] = groups
    expect(
      tool?.packages.map((each) => [
        each.ecosystem,
        each.package,
        each.severity,
        each.alerts.length
      ])
    ).toEqual([
      ['NPM', 'sample-a', 'critical', 2],
      ['NPM', 'sample-b', 'high', 1],
      ['PIP', 'sample-a', 'low', 1]
    ])
    expect(severityCounts(tool?.packages ?? [])).toEqual([
      { severity: 'critical', count: 1 },
      { severity: 'high', count: 1 },
      { severity: 'low', count: 1 }
    ])
  })

  it('keeps the same repository of two accounts apart', () => {
    const groups = dependabotGroups(
      [
        source([{ repository: 'org/tool', alerts: [alert(1)] }]),
        source([{ repository: 'org/tool', alerts: [alert(1)] }], {}, 'bea')
      ],
      ALL,
      '',
      [],
      NOW
    )
    expect(new Set(groups.flatMap((each) => each.packages.map((pkg) => pkg.id))).size).toBe(2)
  })

  it('hides a snoozed alert only while the snooze runs, for that alert at no higher severity', () => {
    const snoozed = shown([alert(1)], { 'ada/tool#1': snooze('high') })
    expect(snoozed?.packages).toEqual([])
    expect(snoozed?.snoozedPackages.map((each) => each.snoozed.length)).toEqual([1])
    // A new alert of the same package isn't hidden by it, and the package shows again.
    // It is as severe as what it shows, not as the alert snoozed.
    const newer = shown([alert(1, { severity: 'critical' }), alert(5, { severity: 'low' })], {
      'ada/tool#1': snooze('critical')
    })
    expect(newer?.packages[0]?.alerts.map((each) => each.number)).toEqual([5])
    expect(newer?.packages[0]?.snoozed.map((each) => each.number)).toEqual([1])
    expect(newer?.packages[0]?.severity).toBe('low')
    // Raised to critical since, ended, or another advisory under the same number: shown.
    expect(
      shown([alert(1, { severity: 'critical' })], { 'ada/tool#1': snooze('high') })?.packages
    ).toHaveLength(1)
    expect(
      shown([alert(1)], { 'ada/tool#1': snooze('high', '2026-12-15T09:00:00.000Z') })?.packages
    ).toHaveLength(1)
    expect(
      shown([alert(1)], { 'ada/tool#1': { ...snooze('high'), advisory: 'GHSA-cccc-dddd-eeee' } })
        ?.packages
    ).toHaveLength(1)
  })

  it('follows the scope, and a search keeps only the packages it matches', () => {
    const sources = [
      source([
        {
          repository: 'ada/tool',
          alerts: [alert(1, { package: 'sample-a' }), alert(2, { package: 'sample-b' })]
        },
        { repository: 'ada/site', alerts: [alert(3)] }
      ])
    ]
    const workspace = ['github.com/ADA/Site']
    expect(
      dependabotGroups(sources, { kind: 'workspace' }, '', workspace, NOW).map(
        (each) => each.repository
      )
    ).toEqual(['ada/site'])
    expect(
      dependabotGroups(
        sources,
        { kind: 'repository', repository: 'github.com/Ada/Tool' },
        '',
        [],
        NOW
      ).map((each) => each.repository)
    ).toEqual(['ada/tool'])
    const searched = dependabotGroups(sources, ALL, 'sample-b', [], NOW)
    expect(
      searched.map((each) => [each.repository, each.packages.map((pkg) => pkg.package)])
    ).toEqual([['ada/tool', ['sample-b']]])
    expect(
      dependabotGroups(sources, ALL, 'GHSA-aaaa-bbbb-0003', [], NOW).map((each) => each.repository)
    ).toEqual(['ada/site'])
    expect(dependabotGroups(sources, ALL, 'tool #2', [], NOW)[0]?.packages[0]?.package).toBe(
      'sample-b'
    )
  })
})

describe('a package’s alerts', () => {
  const [group] =
    dependabotGroups(
      [
        source([
          {
            repository: 'ada/tool',
            alerts: [
              alert(1, { firstPatched: '2.0.0', relationship: 'direct' }),
              alert(2, { firstPatched: '3.1.0', relationship: 'transitive' }),
              alert(3, { firstPatched: null, relationship: 'transitive' })
            ]
          }
        ])
      ],
      ALL,
      '',
      [],
      NOW
    )[0]?.packages ?? []

  it('count the alerts listing a patch, each its own: never one version for all', () => {
    expect(group === undefined ? null : patchesListed(group)).toBe(2)
  })

  it('say what they all agree on, and nothing when they differ', () => {
    if (group === undefined) throw new Error('no package')
    expect(agreed(group, (each) => each.relationship)).toBeNull()
    expect(agreed(group, (each) => each.manifest)).toBe('pnpm-lock.yaml')
  })
})
