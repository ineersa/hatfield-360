import { expect, it } from 'vitest'
import { sessionTitle } from './session-title'

it('shows the launch name once, preserving brackets in the prompt and ordinary titles', () => {
  const sandbox = 'prod-loops'
  const title = '[sandbox prod-loops] Review [api]'
  expect(sessionTitle({ sandbox, title })).toBe('[prod-loops] Review [api]')
  expect(sessionTitle({ sandbox, title: 'Review [api]' })).toBe('[prod-loops] Review [api]')
  expect(sessionTitle({ title })).toBe('[sandbox prod-loops] Review [api]')
})
