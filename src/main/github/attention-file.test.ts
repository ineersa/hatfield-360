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
})
