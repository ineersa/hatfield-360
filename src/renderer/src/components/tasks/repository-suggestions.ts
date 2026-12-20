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

/** Typed text, with the host it names apart: a first part with a dot, as no owner's name has one. */
function typedName(query: string): { host: string | null; name: string } {
  const typed = query.trim().toLowerCase()
  const slash = typed.indexOf('/')
  const first = typed.slice(0, slash)
  return slash > 0 && first.includes('.')
    ? { host: first, name: typed.slice(slash + 1) }
    : { host: null, name: typed }
}

/**
 * The repositories of every account whose owner, name or host holds the typed text, in any case:
 * names starting with it first, then in the order GitHub gave them. All of them with nothing typed.
 * `host/…` takes only that host's, github.com's too, from the start of their owner.
 */
export function matchingSuggestions(
  accounts: readonly SuggestedRepositories[],
  board: readonly Pick<BoardRepository, 'id' | 'added'>[],
  query: string
): Suggestion[] {
  const { host: only, name: typed } = typedName(query)
  const added = new Set(
    board.flatMap((each) =>
      each.added === null ? [] : [`${each.id.toLowerCase()} ${each.added.account}`]
    )
  )
  const matching = accounts.flatMap(({ host, login, repositories }) => {
    if (only !== null && only !== host) return []
    // github.com goes unsaid in its names, so “hub” isn't a match for them all.
    const hostNamed =
      only === null && (host !== 'github.com' || typed.includes('.')) && host.includes(typed)
    return repositories
      .map((id) => ({ id, name: id.toLowerCase().split('/').slice(-2).join('/') }))
      .filter(
        ({ name }) => hostNamed || (only === null ? name.includes(typed) : name.startsWith(typed))
      )
      .map(({ id }) => ({ id, added: added.has(`${id.toLowerCase()} ${login}`) }))
  })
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
  const gaps = suggestions.accounts.flatMap(({ host, more, partial, problem }) => [
    ...(problem === null ? [] : [problem]),
    ...(more ? [`Only the most recently pushed on ${host} are listed.`] : []),
    ...(partial ? [`GitHub didn’t give every repository on ${host}.`] : [])
  ])
  return gaps.length === 0 ? null : `${gaps.join(' ')} ${BY_NAME}`
}

const BY_NAME = 'Type the full name of any other.'
