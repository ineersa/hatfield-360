import { describe, expect, it } from 'vitest'
import type { TaskRepositorySuggestions } from '../../../../shared/task-board-api'
import { nextSelectableIndex, suggestedRepositories } from './add-project-suggestions'

const boardRepository = (
  id: string,
  added: { account: string; origin: 'added' | 'imported' } | null
) => ({ id, added })

const listed: TaskRepositorySuggestions = {
  status: 'listed',
  accounts: [
    {
      host: 'github.com',
      login: 'ada',
      repositories: ['org/zeta', 'org/Alpha', 'org/beta', 'org/workspace-only'],
      problem: null
    }
  ]
}

describe('Add project suggestions', () => {
  it('sorts alphabetically, marks added projects only (not workspace-only), and filters locally', () => {
    const board = [
      boardRepository('org/beta', { account: 'ada', origin: 'added' }),
      boardRepository('org/workspace-only', null)
    ]
    expect(suggestedRepositories(listed, board, true, '')).toEqual([
      { name: 'org/Alpha', added: false },
      { name: 'org/beta', added: true },
      { name: 'org/workspace-only', added: false },
      { name: 'org/zeta', added: false }
    ])
    expect(suggestedRepositories(listed, board, true, 'BETA')).toEqual([
      { name: 'org/beta', added: true }
    ])
    expect(suggestedRepositories(listed, board, false, '')).toEqual([
      { name: 'org/Alpha', added: false },
      { name: 'org/beta', added: false },
      { name: 'org/workspace-only', added: false },
      { name: 'org/zeta', added: false }
    ])
  })

  it('skips Added rows during ArrowDown and ArrowUp navigation', () => {
    const rows = [
      { name: 'org/a', added: true },
      { name: 'org/b', added: false },
      { name: 'org/c', added: true },
      { name: 'org/d', added: false }
    ]
    expect(nextSelectableIndex(rows, null, 1)).toBe(1)
    expect(nextSelectableIndex(rows, 1, 1)).toBe(3)
    expect(nextSelectableIndex(rows, 3, 1)).toBe(3)
    expect(nextSelectableIndex(rows, 3, -1)).toBe(1)
    expect(nextSelectableIndex(rows, 1, -1)).toBe(null)
    expect(nextSelectableIndex([{ name: 'org/only', added: true }], null, 1)).toBe(null)
  })
})
