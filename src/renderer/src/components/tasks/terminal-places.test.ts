import { describe, expect, it } from 'vitest'
import { terminalPlaces } from './terminal-places'

describe('terminalPlaces', () => {
  it('tells apart same-named folders, tabs in the same folder and the panes of a split', () => {
    const places = terminalPlaces(
      [
        { id: 'a', label: 'app', cwd: '/work/one/app' },
        { id: 'b', label: 'app', cwd: '/work/two/app' },
        { id: 'c', label: 'app', cwd: '/work/two/app' },
        { id: 'd', label: 'api', cwd: '/work/api' }
      ],
      { a: ['pty-1'], b: ['pty-2', 'pty-3'], c: ['pty-4'], d: ['pty-5'] }
    )
    expect(Object.fromEntries(places)).toEqual({
      'pty-1': 'app · one',
      'pty-2': 'app · two · tab 1 of 2 · pane 1 of 2',
      'pty-3': 'app · two · tab 1 of 2 · pane 2 of 2',
      'pty-4': 'app · two · tab 2 of 2',
      'pty-5': 'api'
    })
  })
})
