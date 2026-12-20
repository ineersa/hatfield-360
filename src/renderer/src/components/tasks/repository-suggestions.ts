import type { BoardRepository } from '@/state/task-board-sync'
import type {
  SuggestedRepositories,
  TaskRepositorySuggestions
} from '../../../../shared/task-board-api'

/** A repository offered in Add project. */
export type Suggestion = {
  /** What the field takes for it: `owner/repo`, or `host/owner/repo` on a ghe.com tenant. */
  id: string
  /** Added to Tasks for the account it is listed for already. */
  added: boolean
}

/** Typed text as suggestions' ids are compared with it: github.com, which they leave out, may be named. */
const asTyped = (query: string): string =>
  query
    .trim()
    .toLowerCase()
    .replace(/^github\.com\//, '')

/**
 * The repositories of every account whose host, owner or name holds the typed text, in any case:
 * names starting with it first, then in the order GitHub gave them. All of them with nothing typed.
 */
export function matchingSuggestions(
  accounts: readonly SuggestedRepositories[],
  board: readonly Pick<BoardRepository, 'id' | 'added'>[],
  query: string
): Suggestion[] {
  const typed = asTyped(query)
  const added = new Set(
    board.flatMap((each) =>
      each.added === null ? [] : [`${each.id.toLowerCase()} ${each.added.account}`]
    )
  )
  const matching = accounts.flatMap(({ login, repositories }) =>
    repositories
      .filter((id) => id.toLowerCase().includes(typed))
      .map((id) => ({ id, added: added.has(`${id.toLowerCase()} ${login}`) }))
  )
  if (typed === '') return matching
  const named = (each: Suggestion): boolean =>
    each.id
      .slice(each.id.lastIndexOf('/') + 1)
      .toLowerCase()
      .startsWith(typed)
  return [...matching.filter(named), ...matching.filter((each) => !named(each))]
}

/** What the list leaves out, per account, and how to add it all the same; null when it is complete. */
export function suggestionGaps(suggestions: TaskRepositorySuggestions): string | null {
  if (suggestions.status === 'problem') return `${suggestions.message} Type the full name instead.`
  const gaps = suggestions.accounts.flatMap(({ host, repositories, more, partial, problem }) => {
    if (problem !== null) return [problem]
    if (more) return [`Only the ${repositories.length} most recently pushed on ${host} are listed.`]
    return partial ? [`GitHub didn’t list every repository on ${host}.`] : []
  })
  return gaps.length === 0 ? null : `${gaps.join(' ')} ${BY_NAME}`
}

const BY_NAME = 'Type the full name of any other.'
