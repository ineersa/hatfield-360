import { expect, it } from 'vitest'
import { LeadOwnership } from './lead-ownership'

it('keeps the owning pane across continuation and compaction, not another claimant', () => {
  const ownership = new LeadOwnership()
  const live = [
    { launchId: 'pane', conversation: 'original', resumed: false },
    { launchId: 'impostor', conversation: 'original', resumed: false }
  ]
  expect(ownership.claim('original', 'pane', live, false)).toBe(true)
  expect(ownership.claim('original', 'pane', live, true)).toBe(true)
  expect(ownership.claim('original', 'impostor', live, true)).toBe(false)
  expect(ownership.move('original', 'compacted', 'pane')).toBe(true)
  expect(
    ownership.owner('compacted', [{ launchId: 'pane', conversation: 'compacted', resumed: false }])
  ).toBe('pane')
})

it('keeps ownership when the user resumes a different conversation within the same launch', () => {
  const ownership = new LeadOwnership()
  expect(
    ownership.claim(
      'original',
      'pane',
      [{ launchId: 'pane', conversation: 'original', resumed: false }],
      false
    )
  ).toBe(true)
  expect(ownership.move('original', 'provider-resumed', 'pane')).toBe(true)
  expect(
    ownership.owner('provider-resumed', [
      { launchId: 'pane', conversation: 'provider-resumed', resumed: false }
    ])
  ).toBe('pane')
  expect(ownership.move('provider-resumed', 'stolen', 'impostor')).toBe(false)
})

it('transfers only to an app-selected resume after the owning launch exits', () => {
  const ownership = new LeadOwnership()
  const original = { launchId: 'original-pane', conversation: 'session', resumed: false }
  const resumed = { launchId: 'new-pane', conversation: 'session', resumed: true }
  expect(ownership.claim('session', original.launchId, [original], false)).toBe(true)
  expect(ownership.claim('session', resumed.launchId, [original, resumed], true)).toBe(false)
  expect(
    ownership.claim(
      'session',
      'impostor',
      [{ launchId: 'impostor', conversation: 'session', resumed: false }],
      true
    )
  ).toBe(false)
  expect(ownership.claim('session', resumed.launchId, [resumed], true)).toBe(true)
  expect(ownership.owner('session', [resumed])).toBe('new-pane')
})

it('refuses a collision without losing either live launch’s original worker group', () => {
  const ownership = new LeadOwnership()
  const live = [
    { launchId: 'one', conversation: 'first', resumed: false },
    { launchId: 'two', conversation: 'second', resumed: false }
  ]
  expect(ownership.claim('first', 'one', live, false)).toBe(true)
  expect(ownership.claim('second', 'two', live, false)).toBe(true)
  const moved = [
    { launchId: 'one', conversation: 'second', resumed: false },
    { launchId: 'two', conversation: 'second', resumed: false }
  ]
  expect(ownership.move('first', 'second', 'one')).toBe(false)
  expect(ownership.owner('first', moved)).toBe('one')
  expect(ownership.owner('second', moved)).toBe('two')
  expect(ownership.claim('second', 'one', moved, true)).toBe(false)
  expect(ownership.conversation('one')).toBe('first')
})
