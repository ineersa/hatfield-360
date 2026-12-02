import { expect, it } from 'vitest'
import { LeadOwnership } from './lead-ownership'

it('keeps the owning pane across continuation and compaction, not another live claimant', () => {
  const ownership = new LeadOwnership()
  const original = { launchId: 'pane', conversation: 'original' }
  expect(ownership.claim('original', 'pane', [original])).toBe(true)
  const live = [original, { launchId: 'impostor', conversation: 'original' }]
  expect(ownership.claim('original', 'pane', live)).toBe(true)
  expect(ownership.claim('original', 'impostor', live)).toBe(false)
  expect(ownership.move('original', 'compacted', 'pane')).toBe(true)
  expect(ownership.owner('compacted', [{ launchId: 'pane', conversation: 'compacted' }])).toBe(
    'pane'
  )
})

it('keeps ownership when the user resumes a different conversation within the same launch', () => {
  const ownership = new LeadOwnership()
  expect(
    ownership.claim('original', 'pane', [{ launchId: 'pane', conversation: 'original' }])
  ).toBe(true)
  expect(ownership.move('original', 'provider-resumed', 'pane')).toBe(true)
  expect(
    ownership.owner('provider-resumed', [{ launchId: 'pane', conversation: 'provider-resumed' }])
  ).toBe('pane')
  expect(ownership.move('provider-resumed', 'stolen', 'impostor')).toBe(false)
})

it('lets the sole manual-resume claimant regain a dead owner’s group and notice route', () => {
  const ownership = new LeadOwnership()
  const original = { launchId: 'old-pane', conversation: 'session' }
  const manual = { launchId: 'manual-resume-pane', conversation: 'session' }
  expect(ownership.claim('session', original.launchId, [original])).toBe(true)
  expect(ownership.claim('session', manual.launchId, [original, manual])).toBe(false)
  expect(ownership.owner('session', [manual])).toBe('manual-resume-pane')
  expect(ownership.claim('session', manual.launchId, [manual])).toBe(true)
})

it('refuses both claimants when an owner has exited and two panes report its conversation', () => {
  const ownership = new LeadOwnership()
  expect(ownership.claim('session', 'old', [{ launchId: 'old', conversation: 'session' }])).toBe(
    true
  )
  const live = [
    { launchId: 'one', conversation: 'session' },
    { launchId: 'two', conversation: 'session' }
  ]
  expect(ownership.owner('session', live)).toBeUndefined()
  expect(ownership.claim('session', 'one', live)).toBe(false)
  expect(ownership.claim('session', 'two', live)).toBe(false)
})

it('recovers a persisted group after restart without app-selected resume metadata', () => {
  const ownership = new LeadOwnership()
  const live = [{ launchId: 'manual-resume-pane', conversation: 'saved-session' }]
  expect(ownership.owner('saved-session', live)).toBe('manual-resume-pane')
  expect(ownership.claim('saved-session', 'manual-resume-pane', live)).toBe(true)
})

it('refuses a collision without losing either live launch’s original worker group', () => {
  const ownership = new LeadOwnership()
  const live = [
    { launchId: 'one', conversation: 'first' },
    { launchId: 'two', conversation: 'second' }
  ]
  expect(ownership.claim('first', 'one', live)).toBe(true)
  expect(ownership.claim('second', 'two', live)).toBe(true)
  const moved = [
    { launchId: 'one', conversation: 'second' },
    { launchId: 'two', conversation: 'second' }
  ]
  expect(ownership.move('first', 'second', 'one')).toBe(false)
  expect(ownership.owner('first', moved)).toBe('one')
  expect(ownership.owner('second', moved)).toBe('two')
  expect(ownership.claim('second', 'one', moved)).toBe(false)
  expect(ownership.conversation('one')).toBe('first')
})
