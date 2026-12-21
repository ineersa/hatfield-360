import type { BoardRepository } from '@/state/task-board-sync'
import type { TaskRepositorySuggestions } from '../../../../shared/task-board-api'

export type SuggestedRepository = { name: string; added: boolean }

/**
 * Deduplicates, filters, sorts and marks repositories already added to Tasks (never workspace-only
 * projects) for the accounts that answered Add project.
 */
export function suggestedRepositories(
  suggestions: TaskRepositorySuggestions | null,
  board: readonly Pick<BoardRepository, 'id' | 'added'>[],
  verified: boolean,
  query: string
): SuggestedRepository[] {
  if (suggestions?.status !== 'listed') return []
  const addedKeys = new Set(
    verified
      ? board.flatMap((each) =>
          each.added === null
            ? []
            : [`${each.added.account.toLowerCase()}\0${each.id.toLowerCase()}`]
        )
      : []
  )
  const typed = query.trim().toLowerCase()
  const byName = new Map<string, SuggestedRepository>()
  for (const account of suggestions.accounts) {
    const login = account.login.toLowerCase()
    for (const name of account.repositories) {
      const lower = name.toLowerCase()
      if (typed !== '' && !lower.includes(typed)) continue
      const added = addedKeys.has(`${login}\0${lower}`)
      const existing = byName.get(lower)
      if (existing === undefined) byName.set(lower, { name, added })
      else if (existing.added && !added) byName.set(lower, { name: existing.name, added: false })
    }
  }
  return [...byName.values()].toSorted((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  )
}

/** Moves the active combobox index across selectable (non-Added) rows only. */
export function nextSelectableIndex(
  rows: readonly SuggestedRepository[],
  active: number | null,
  direction: 1 | -1
): number | null {
  if (rows.length === 0) return null
  if (direction === 1) {
    for (let index = (active ?? -1) + 1; index < rows.length; index++) {
      if (!rows[index]?.added) return index
    }
    return active !== null && !rows[active]?.added ? active : null
  }
  if (active === null) return null
  for (let index = active - 1; index >= 0; index--) {
    if (!rows[index]?.added) return index
  }
  return null
}
