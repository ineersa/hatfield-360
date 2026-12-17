import { describe, expect, it } from 'vitest'
import { fileContents, loaded, STATE_UNAVAILABLE } from './attention-file'

const entry = (changes: Record<string, unknown> = {}) => ({
  host: 'github.com',
  login: 'ada',
  syncedAt: null,
  pages: [],
  triage: {},
  ...changes
})

const file = (...accounts: unknown[]): string => JSON.stringify({ version: 1, accounts })

describe('the GitHub view’s saved choices', () => {
  it('reads no file as no choices, and refuses one that is there but empty, cut short or of another version', () => {
    expect(loaded(null).tracking.size).toBe(0)
    const written = file(entry({ tracked: ['acme/widgets'], stopped: ['ada/old'] }))
    for (const damaged of [
      '',
      '\n',
      written.slice(0, -2),
      JSON.stringify({ version: 2, accounts: [] }),
      JSON.stringify({ version: 1 })
    ])
      expect(() => loaded(damaged)).toThrow(STATE_UNAVAILABLE)
    expect(loaded(written).tracking.get('github.com ada')).toEqual({
      tracked: ['acme/widgets'],
      stopped: ['ada/old']
    })
  })

  it('refuses an account named twice, or tracking not as written, rather than resume what was stopped', () => {
    for (const damaged of [
      file(entry({ tracked: [], stopped: ['ada/old'] }), entry({ tracked: [], stopped: [] })),
      file(entry({ tracked: [], stopped: 'ada/old' })),
      file(entry({ stopped: ['ada/old'] })),
      file(entry({ tracked: ['acme/..'], stopped: [] })),
      // An entry for no account this app reads, holding a choice.
      file(entry({ host: 'not a host', tracked: [], stopped: ['ada/old'] }))
    ])
      expect(() => loaded(damaged)).toThrow(STATE_UNAVAILABLE)
  })

  it('takes pins as tracking only without tracking saved, and writes tracking alone back', () => {
    const pins = [{ repository: 'acme/widgets', field: 'Workflow' }]
    const legacy = loaded(file(entry({ pins })))
    expect(legacy.tracking.get('github.com ada')).toEqual({
      tracked: ['acme/widgets'],
      stopped: []
    })
    // Both kept: the newer tracking wins, the pins are never merged back in.
    const mixed = loaded(file(entry({ pins, tracked: [], stopped: ['acme/widgets'] })))
    expect(mixed.tracking.get('github.com ada')).toEqual({ tracked: [], stopped: ['acme/widgets'] })
    const written = fileContents(mixed.states, mixed.tracking)
    expect(written).not.toContain('pins')
    expect(loaded(written).tracking).toEqual(mixed.tracking)
  })

  it('keeps no credential a saved mark, time or excluded read holds, and keeps the valid entries and choices beside it', () => {
    const marker = 'GH_TOKEN=MARKER0123456789abcdef'
    const at = '2026-12-12T08:00:00Z'
    const marks = {
      responseAt: at,
      changeRequests: ['lin'],
      failingChecks: ['lint'],
      conflicting: false
    }
    const triage = (changes: Record<string, unknown>) => ({
      action: 'snoozed',
      until: at,
      marks: { ...marks, ...changes }
    })
    const repository = (name: string, changes: Record<string, unknown> = {}) => ({
      repository: name,
      owned: true,
      baselineAt: at,
      readAt: at,
      read: null,
      carried: [],
      fields: [],
      fieldsProblem: null,
      problem: null,
      excluded: 'archived',
      ...changes
    })
    const incoming = (changes: Record<string, unknown>) => ({
      syncedAt: at,
      problem: null,
      owned: [],
      ownedTotal: 0,
      repositories: { 'acme/ok': repository('acme/ok') },
      ...changes
    })
    const choices = { tracked: ['acme/widgets'], stopped: ['ada/old'] }
    const valid = { 'github.com/acme/widgets#2': triage({}) }
    for (const changes of [
      { triage: { ...valid, 'github.com/acme/widgets#1': triage({ failingChecks: [marker] }) } },
      { triage: { ...valid, 'github.com/acme/widgets#1': triage({ changeRequests: [marker] }) } },
      { triage: { ...valid, 'github.com/acme/widgets#1': triage({ responseAt: marker }) } },
      { triage: { ...valid, 'github.com/acme/widgets#1': { ...triage({}), until: marker } } },
      { syncedAt: marker },
      { incoming: incoming({ syncedAt: marker }) },
      {
        incoming: incoming({
          repositories: {
            'acme/ok': repository('acme/ok'),
            'acme/old': repository('acme/old', { readAt: marker })
          }
        })
      },
      {
        incoming: incoming({
          repositories: {
            'acme/ok': repository('acme/ok'),
            'acme/old': repository('acme/old', { baselineAt: marker })
          }
        })
      }
    ]) {
      const read = loaded(
        file(
          entry({
            ...choices,
            incoming: incoming({}),
            triage: valid,
            ...changes
          })
        )
      )
      const written = fileContents(read.states, read.tracking)
      expect(JSON.stringify([...read.states.values()])).not.toContain('MARKER')
      expect(written).not.toContain('MARKER')
      // The opt-outs stay, and so do valid siblings.
      expect(read.tracking.get('github.com ada')).toEqual(choices)
      expect(written).toContain('acme/ok')
      // The valid triage entry stays, beside a damaged one dropped.
      expect(written).toContain('github.com/acme/widgets#2')
    }
  })
})
