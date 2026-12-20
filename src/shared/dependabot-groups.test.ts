import { describe, expect, it } from 'vitest'
import type {
  DependabotAlert,
  DependabotCoverage,
  DependabotSnooze,
  DependabotSource
} from './dependabot-api'
import type { QueueScope } from './github-attention'
import type { AttentionSource } from './github-attention-api'
import {
  catchUpDue,
  confirmedZero,
  coverageTally,
  dependabotGroups,
  dependabotPhase,
  livePackages,
  liveUndo,
  packageId,
  patchesListed,
  patchRanges,
  severityCounts,
  manifestText,
  openPackages,
  statedText,
  stillAsked,
  trackedKeys,
  visibleDependabot
} from './dependabot-groups'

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
    unshown: [],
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
      id: null,
      coverage: 'checked',
      total: alerts.length,
      alerts
    })),
    snoozes
  }
}

const ALL = { kind: 'all' } as const

/** A patch range's own fields: its range, and whether it was stated in a form not shown. */
const at = (range: string | null, rangeUnshown = false) => ({ range, rangeUnshown })

const snooze = (severity: DependabotSnooze['severity'], until = TOMORROW): DependabotSnooze => ({
  until,
  advisory: 'GHSA-aaaa-bbbb-0001',
  severity
})
const shown = (alerts: DependabotAlert[], snoozes: Record<string, DependabotSnooze>) =>
  dependabotGroups([source([{ repository: 'ada/Tool', alerts }], snoozes)], ALL, '', [], NOW)[0]

/** What a package's alerts say of their relationship, in words as `statedText` gives them. */
function words(alerts: DependabotAlert[]): string | null {
  const pkg = dependabotGroups([source([{ repository: 'ada/tool', alerts }])], ALL, '', [], NOW)[0]
    ?.packages[0]
  if (pkg === undefined) throw new Error('no package')
  return statedText(
    pkg,
    (each) => each.relationship,
    (value) => value,
    'mixed',
    'not stated'
  )
}

/** What a package's alerts say of their manifest, as the screen words it. */
function manifest(alerts: DependabotAlert[]): string | null {
  const pkg = dependabotGroups([source([{ repository: 'ada/tool', alerts }])], ALL, '', [], NOW)[0]
    ?.packages[0]
  if (pkg === undefined) throw new Error('no package')
  return manifestText(pkg)
}

/** `ada/tool` read with `coverage`, its alerts and snoozes. */
const readAs = (
  coverage: 'checked' | 'partial',
  alerts: DependabotAlert[],
  snoozes: Record<string, DependabotSnooze> = {}
) =>
  dependabotGroups(
    [
      {
        ...source([{ repository: 'ada/tool', alerts }], snoozes),
        repositories: [{ repository: 'ada/tool', id: null, coverage, total: alerts.length, alerts }]
      }
    ],
    ALL,
    '',
    [],
    NOW
  )

/** The queue's read for `login`: what it owns and tracks; names are made up. */
const queue = (login: string, pins: string[], owned: { repository: string; archived: boolean }[]) =>
  ({
    account: { host: 'github.com', login },
    syncedAt: null,
    problem: null,
    total: 0,
    items: [],
    triage: {},
    incoming: {
      syncedAt: null,
      problem: null,
      owned: owned.map((each) => ({
        ...each,
        id: null,
        fork: false,
        issuesEnabled: true,
        openIssues: 0
      })),
      ownedTotal: owned.length,
      stopped: [],
      repositories: pins.map((repository) => ({
        repository,
        id: null,
        owned: false,
        tracked: true,
        readAt: null,
        baselineAt: null,
        evidence: null,
        partial: false,
        problem: null,
        excluded: null
      }))
    },
    visibility: { status: 'ready', ignored: [], hidden: [] }
  }) satisfies AttentionSource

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

  it('group patches by the range each advisory states, keeping ranges without a patch apart', () => {
    const [mixed] =
      dependabotGroups(
        [
          source([
            {
              repository: 'ada/tool',
              alerts: [
                alert(1, { firstPatched: '2.0.0' }),
                alert(2, { firstPatched: '2.0.1' }),
                { ...alert(3, { firstPatched: null }), vulnerableRange: '>= 3.0.0, < 3.2.0' },
                { ...alert(4, { firstPatched: '2.0.0' }), vulnerableRange: null },
                { ...alert(5, { firstPatched: null }), unshown: ['firstPatched'] },
                {
                  ...alert(6, { firstPatched: null }),
                  vulnerableRange: null,
                  unshown: ['vulnerableRange', 'firstPatched']
                }
              ]
            }
          ])
        ],
        ALL,
        '',
        [],
        NOW
      )[0]?.packages ?? []
    // A patch listed in a form not shown is neither a version nor "no patch listed".
    expect(mixed === undefined ? null : patchRanges(mixed)).toEqual([
      { ...at('< 2.0.0'), alerts: 3, patched: ['2.0.0', '2.0.1'], patchUnshown: 1, unpatched: 0 },
      { ...at('>= 3.0.0, < 3.2.0'), alerts: 1, patched: [], patchUnshown: 0, unpatched: 1 },
      { ...at(null), alerts: 1, patched: ['2.0.0'], patchUnshown: 0, unpatched: 0 },
      { ...at(null, true), alerts: 1, patched: [], patchUnshown: 1, unpatched: 0 }
    ])
    expect(mixed === undefined ? null : patchesListed(mixed)).toBe(5)
  })

  it('call a field mixed only for distinct stated values, never for one and an unknown', () => {
    expect(words([alert(1, { relationship: 'direct' })])).toBe('direct')
    expect(words([alert(1, { relationship: 'direct' }), alert(2, { relationship: null })])).toBe(
      'direct (not stated for all)'
    )
    expect(
      words([alert(1, { relationship: 'direct' }), alert(2, { relationship: 'transitive' })])
    ).toBe('mixed')
    expect(words([alert(1, { relationship: null })])).toBe('not stated')
  })

  it('name a manifest stated in a form not shown as such, never as one GitHub left out', () => {
    const unshown = { ...alert(2), manifest: null, unshown: ['manifest' as const] }
    const left = { ...alert(3), manifest: null }
    const other = { ...alert(4), manifest: 'go.sum' }
    expect(manifest([unshown])).toBe('Manifest not shown')
    expect(manifest([alert(1), unshown])).toBe('pnpm-lock.yaml (not shown for all)')
    expect(manifest([alert(1), unshown, left])).toBe('pnpm-lock.yaml (not shown or stated for all)')
    expect(manifest([unshown, left])).toBe('Manifest not shown (not stated for all)')
    expect(manifest([alert(1), left])).toBe('pnpm-lock.yaml (not stated for all)')
    expect(manifest([left])).toBeNull()
    // Only manifests shown are told apart: two of them are several, whatever else is unshown.
    expect(manifest([alert(1), other, unshown])).toBe('Several manifests')
  })
})

describe('confirmedZero', () => {
  it('says nothing is open only for complete clean reads counting none, never when all are snoozed', () => {
    expect(confirmedZero(readAs('checked', []))).toBe(true)
    expect(confirmedZero(readAs('partial', []))).toBe(false)
    expect(confirmedZero(readAs('checked', [alert(1)], { 'ada/tool#1': snooze('high') }))).toBe(
      false
    )
    expect(confirmedZero([])).toBe(false)
  })
})

describe('openPackages', () => {
  it('counts a package wholly snoozed as open, apart, and as nothing to act on now', () => {
    expect(openPackages(readAs('checked', [alert(1)], { 'ada/tool#1': snooze('high') }))).toEqual({
      open: 1,
      snoozed: 1,
      top: null
    })
  })

  it('counts each package once, partly snoozed or not, most severe of those not wholly snoozed', () => {
    const alerts = [
      alert(1),
      alert(2, { severity: 'critical' }),
      alert(3, { package: 'sample-b', severity: 'critical' }),
      alert(4, { package: 'sample-c', severity: 'moderate' })
    ]
    expect(
      openPackages(
        readAs('checked', alerts, {
          // sample-a's critical alert and all of sample-b: sample-a still shows, as high.
          'ada/tool#2': { ...snooze('critical'), advisory: 'GHSA-aaaa-bbbb-0002' },
          'ada/tool#3': { ...snooze('critical'), advisory: 'GHSA-aaaa-bbbb-0003' }
        })
      )
    ).toEqual({ open: 3, snoozed: 1, top: 'high' })
  })

  it('counts nothing for a read with no open alert', () => {
    expect(openPackages(readAs('checked', []))).toEqual({ open: 0, snoozed: 0, top: null })
  })
})

describe('visibleDependabot', () => {
  const read = source(
    [
      { repository: 'ada/tool', alerts: [alert(1)] },
      { repository: 'acme/gears', alerts: [alert(2)] },
      { repository: 'ada/old', alerts: [alert(3)] }
    ],
    { 'acme/gears#2': snooze('high'), 'ada/tool#1': snooze('high') }
  )

  it('shows only repositories the account owns or pins now, with their snoozes', () => {
    const [visible] = visibleDependabot(
      [read],
      [
        queue(
          'ada',
          [],
          [
            { repository: 'Ada/Tool', archived: false },
            { repository: 'ada/old', archived: true }
          ]
        )
      ]
    )
    expect(visible?.repositories.map((each) => each.repository)).toEqual(['ada/tool'])
    expect(Object.keys(visible?.snoozes ?? {})).toEqual(['ada/tool#1'])
  })

  it('shows nothing of an account the queue doesn’t confirm', () => {
    expect(visibleDependabot([read], [queue('eve', ['acme/gears'], [])])).toEqual([])
  })
})

describe('what the screen keeps of a package after a read', () => {
  const ADA = { host: 'github.com', login: 'ada' }
  const snoozedRead = source(
    [{ repository: 'ada/tool', alerts: [alert(1), alert(2, { package: 'sample-b' })] }],
    {
      'ada/tool#1': snooze('high')
    }
  )
  /** The same repository read again without access: nothing of its alerts comes back. */
  const revoked: DependabotSource = {
    ...snoozedRead,
    repositories: [
      { repository: 'ada/tool', id: null, coverage: 'no-access', total: null, alerts: [] }
    ]
  }
  const undo = { account: ADA, repository: 'ada/tool', alerts: [alert(1)] }

  it('keeps Undo only while the alert it restores is still read, snoozed and not ended', () => {
    expect(liveUndo(undo, [snoozedRead], NOW)).toBe(true)
    expect(liveUndo(undo, [revoked], NOW)).toBe(false)
    expect(liveUndo(undo, [{ ...snoozedRead, snoozes: {} }], NOW)).toBe(false)
    expect(liveUndo(undo, [snoozedRead], Date.parse(TOMORROW))).toBe(false)
    // Another advisory under the number, or another account.
    expect(
      liveUndo(
        { ...undo, alerts: [{ number: 1, advisory: 'GHSA-zzzz-zzzz-zzzz' }] },
        [snoozedRead],
        NOW
      )
    ).toBe(false)
    expect(liveUndo({ ...undo, account: { ...ADA, login: 'eve' } }, [snoozedRead], NOW)).toBe(false)
  })

  it('names only packages with an alert read now, so access lost takes what is open of them and nothing else', () => {
    const other = source([{ repository: 'ada/other', alerts: [alert(5, { package: 'sample-c' })] }])
    const before = livePackages([snoozedRead, other])
    expect(before.has(packageId(ADA, 'ada/tool', alert(1)))).toBe(true)
    const after = livePackages([revoked, other])
    expect([...after]).toEqual([packageId(ADA, 'ada/other', alert(5, { package: 'sample-c' }))])
  })
})

describe('catch-up after stopping and tracking again', () => {
  it('reads a repository tracked again in the same opening, once', () => {
    const unread: DependabotSource = {
      ...source([]),
      repositories: [
        { repository: 'acme/gears', id: null, coverage: 'unread', total: null, alerts: [] }
      ]
    }
    // Read once while tracked.
    const asked = new Set(['github.com ada acme/gears'])
    expect(catchUpDue([unread], asked)).toEqual([])
    // Stopped: what was asked of it is forgotten with it.
    const kept = stillAsked(asked, [queue('ada', [], [])])
    expect(kept.size).toBe(0)
    // Tracked again, unread: due once more.
    expect(trackedKeys([queue('ada', ['Acme/Gears'], [])]).has('github.com ada acme/gears')).toBe(
      true
    )
    expect(catchUpDue([unread], kept)).toEqual(['github.com ada acme/gears'])
  })
})

/** The queue after its first listing of the account's owned repositories (made-up names). */
const discovered = (
  login: string,
  owned: string[],
  fields: { pins?: string[]; archived?: string[]; ownedTotal?: number } = {}
): AttentionSource => {
  const base = queue(login, fields.pins ?? [], [
    ...owned.map((repository) => ({ repository, archived: false })),
    ...(fields.archived ?? []).map((repository) => ({ repository, archived: true }))
  ])
  return {
    ...base,
    incoming: {
      ...base.incoming,
      syncedAt: '2026-12-15T11:58:00.000Z',
      ownedTotal: fields.ownedTotal ?? base.incoming.ownedTotal
    }
  }
}
const read = (
  repositories: { repository: string; coverage: DependabotCoverage }[]
): DependabotSource => ({
  ...source([]),
  repositories: repositories.map(({ repository, coverage }) => ({
    repository,
    id: null,
    coverage,
    total: coverage === 'checked' ? 0 : null,
    alerts: []
  }))
})
const WORKSPACE = ['github.com/ada/tool']
const inScope = (
  sources: DependabotSource[],
  attention: AttentionSource[],
  scope: QueueScope = ALL
) => dependabotGroups(visibleDependabot(sources, attention), scope, '', WORKSPACE, NOW)

const phase = (
  groups: ReturnType<typeof inScope>,
  attention: AttentionSource[],
  queueRefreshing: boolean,
  busy: boolean,
  scope: QueueScope = ALL
) => dependabotPhase(groups, attention, scope, WORKSPACE, queueRefreshing, busy)

const one = (repository: string): QueueScope => ({
  kind: 'repository',
  repository: `github.com/${repository}`
})

describe('what the scope’s coverage can say', () => {
  it('tells first discovery, reading newly found repositories and a finished read apart', () => {
    // A cold open: the first read found no targets yet, but it has a time.
    const empty = read([])
    const finding = [queue('ada', [], [])]
    expect(phase(inScope([empty], finding), finding, true, false)).toEqual({
      phase: 'discovering',
      unanswered: 0,
      listing: 'running',
      archived: 0
    })
    // Discovery listed two: the earlier empty read is no answer for them, while main is asked again.
    const found = [discovered('ada', ['ada/tool', 'ada/lib'])]
    expect(phase(inScope([empty], found), found, false, true)).toMatchObject({
      phase: 'reading',
      unanswered: 2,
      listing: 'done'
    })
    // Nothing asked of main any more: still not read, never none tracked.
    expect(phase(inScope([empty], found), found, false, false)).toMatchObject({
      phase: 'read',
      unanswered: 2
    })
    const unread = read([
      { repository: 'ada/tool', coverage: 'unread' },
      { repository: 'ada/lib', coverage: 'unread' }
    ])
    const pending = inScope([unread], found)
    expect(phase(pending, found, false, true)).toMatchObject({ phase: 'reading', unanswered: 0 })
    expect(coverageTally(pending)).toEqual([{ coverage: 'unread', count: 2 }])
    expect(confirmedZero(pending)).toBe(false)
    // GitHub answered: one checked with none open, one with alerts off; neither failed, not zero.
    const answered = inScope(
      [
        read([
          { repository: 'ada/tool', coverage: 'checked' },
          { repository: 'ada/lib', coverage: 'not-enabled' }
        ])
      ],
      found
    )
    expect(phase(answered, found, false, false)).toMatchObject({ phase: 'read', unanswered: 0 })
    expect(coverageTally(answered)).toEqual([
      { coverage: 'checked', count: 1 },
      { coverage: 'not-enabled', count: 1 }
    ])
    expect(confirmedZero(answered)).toBe(false)
    // Still unread once no read runs: it waits for Refresh, not shown as being read.
    expect(phase(pending, found, false, false).phase).toBe('read')
  })

  it('never says none tracked when the first listing of owned repositories failed', () => {
    // Listing failed: no listing time, nothing listing now.
    const failed = [queue('ada', [], [])]
    expect(phase(inScope([read([])], failed), failed, false, false)).toEqual({
      phase: 'unlisted',
      unanswered: 0,
      listing: 'failed',
      archived: 0
    })
    expect(phase([], failed, false, true, one('ada/tool')).phase).toBe('unlisted')
    // A pin is read, but the owned ones are unknown: coverage isn't complete.
    const pinned = [queue('ada', ['acme/gears'], [])]
    const gears = inScope([read([{ repository: 'acme/gears', coverage: 'checked' }])], pinned)
    expect(confirmedZero(gears)).toBe(true)
    expect(phase(gears, pinned, false, false)).toMatchObject({ phase: 'read', listing: 'failed' })
    // The one repository in scope is known: the listing doesn't matter to it.
    expect(phase(gears, pinned, false, false, one('acme/gears')).listing).toBe('done')
  })

  it('says none tracked only once discovery finished, archived where known', () => {
    const none = [discovered('ada', [])]
    expect(phase(inScope([read([])], none), none, true, false).phase).toBe('untracked')
    const owned = [discovered('ada', ['ada/tool'], { archived: ['ada/old'] })]
    const checked = [read([{ repository: 'ada/tool', coverage: 'checked' }])]
    const contribution = inScope(checked, owned, one('acme/upstream'))
    expect(contribution).toEqual([])
    expect(phase(contribution, owned, false, true, one('acme/upstream'))).toEqual({
      phase: 'untracked',
      unanswered: 0,
      listing: 'done',
      archived: 0
    })
    expect(confirmedZero(contribution)).toBe(false)
    expect(phase([], owned, false, false, one('ada/old'))).toMatchObject({
      phase: 'untracked',
      archived: 1
    })
    expect(confirmedZero(inScope(checked, owned))).toBe(true)
  })

  it('reads no alerts of a repository stopped, owned or archived, nor counts it as left out', () => {
    const base = discovered('ada', ['ada/tool', 'ada/lib'], { archived: ['ada/old'] })
    const stopped = [{ ...base, incoming: { ...base.incoming, stopped: ['Ada/Tool', 'ada/old'] } }]
    expect([...trackedKeys(stopped)]).toEqual(['github.com ada ada/lib'])
    // Owned, kept from before a discovery stopping short: tracked like those it listed.
    const kept = {
      ...base,
      incoming: {
        ...base.incoming,
        repositories: [
          {
            repository: 'ada/older',
            id: null,
            owned: true,
            tracked: false,
            readAt: null,
            baselineAt: null,
            evidence: null,
            partial: false,
            problem: 'The latest read of your repositories stopped short of it.',
            excluded: null
          }
        ]
      }
    }
    expect(trackedKeys([kept]).has('github.com ada ada/older')).toBe(true)
    expect(phase([], stopped, false, false, one('ada/old'))).toMatchObject({
      phase: 'untracked',
      archived: 0
    })
  })

  it('says when only the most recently updated owned repositories were listed', () => {
    const capped = [discovered('ada', ['ada/tool'], { ownedTotal: 3 })]
    const groups = inScope([read([{ repository: 'ada/tool', coverage: 'checked' }])], capped)
    expect(phase(groups, capped, false, false)).toMatchObject({ phase: 'read', listing: 'capped' })
  })

  it('counts unanswered repositories only in the scope shown', () => {
    const found = [discovered('ada', ['ada/tool', 'ada/lib'], { pins: ['acme/gears'] })]
    // Main hasn't answered for this account at all yet.
    expect(phase([], found, false, true)).toMatchObject({ phase: 'reading', unanswered: 3 })
    const partly = [read([{ repository: 'ada/lib', coverage: 'checked' }])]
    expect(phase(inScope(partly, found), found, false, true).unanswered).toBe(2)
    expect(
      phase(inScope(partly, found, { kind: 'workspace' }), found, false, true, {
        kind: 'workspace'
      })
    ).toMatchObject({ phase: 'reading', unanswered: 1 })
    expect(
      phase(inScope(partly, found, one('ada/lib')), found, false, true, one('ada/lib'))
    ).toMatchObject({ phase: 'read', unanswered: 0 })
    expect(
      phase(inScope(partly, found, one('Acme/Gears')), found, false, false, one('Acme/Gears'))
    ).toMatchObject({ phase: 'read', unanswered: 1 })
  })

  it('counts each reason a read is incomplete apart, read ones first', () => {
    const states: DependabotCoverage[] = [
      'unread',
      'no-access',
      'checked',
      'skipped',
      'not-enabled',
      'unavailable',
      'partial',
      'no-access'
    ]
    const repositories = states.map((coverage, index) => ({
      repository: `ada/r${index}`,
      coverage
    }))
    const attention = [
      discovered(
        'ada',
        repositories.map((each) => each.repository)
      )
    ]
    expect(coverageTally(inScope([read(repositories)], attention))).toEqual([
      { coverage: 'checked', count: 1 },
      { coverage: 'partial', count: 1 },
      { coverage: 'not-enabled', count: 1 },
      { coverage: 'no-access', count: 2 },
      { coverage: 'unavailable', count: 1 },
      { coverage: 'skipped', count: 1 },
      { coverage: 'unread', count: 1 }
    ])
  })
})
