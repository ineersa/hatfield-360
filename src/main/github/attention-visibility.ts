import type {
  AttentionVisibility,
  GitHubAccount,
  VisibilityRule
} from '../../shared/github-attention-api'
import { type RepositoryListing, repositoryIdOf } from '../../shared/github-attention'
import { isPlainObject } from '../../shared/plain-object'
import { safeNodeId, safeRepository } from './github-text'
import { knownHost, knownLogin } from './pull-request-attention'

/**
 * `userData/github-attention-visibility.json`: per account (host and login), the items ignored
 * and the repositories hidden from Attention, by GitHub's ids and the names they were last
 * verified under. Nothing else: no titles, bodies or anything read of them.
 */
const VISIBILITY_FILE_VERSION = 1

/** At most this many items are ignored, and repositories hidden, per account. */
export const IGNORED_LIMIT = 500
export const HIDDEN_LIMIT = 200

export type VisibilityRules = { ignored: VisibilityRule[]; hidden: VisibilityRule[] }

/** Each account's rules by `host login`. */
export type VisibilityFile = Map<string, VisibilityRules>

export const visibilityAccountKey = (account: GitHubAccount): string =>
  `${account.host} ${account.login}`

export const NO_RULES: VisibilityRules = { ignored: [], hidden: [] }

/** `owner/repo#number`, as an ignored item's name is kept. */
const itemName = (name: unknown): name is string => {
  if (typeof name !== 'string') return false
  const repository = /^([^#]+)#[1-9]\d{0,9}$/.exec(name)?.[1]
  return repository !== undefined && safeRepository(repository)
}

/** A list of rules, each id once; null when any is damaged or the list is too long. */
function rulesOf(
  value: unknown,
  named: (name: unknown) => name is string,
  limit: number
): VisibilityRule[] | null {
  if (!Array.isArray(value) || value.length > limit) return null
  const ids = new Set<string>()
  const rules: VisibilityRule[] = []
  for (const each of value) {
    if (!isPlainObject(each)) return null
    const { id, name } = each
    if (!safeNodeId(id) || !named(name) || ids.has(id)) return null
    ids.add(id)
    rules.push({ id, name })
  }
  return rules
}

/**
 * The saved rules; `text` null for no file, which holds none. Null when the file can't be trusted
 * whole (not JSON, another version, a damaged entry, an account twice): nothing then is dropped
 * or pretended away, and nothing is written over it.
 */
export function visibilityFileOf(text: string | null): VisibilityFile | null {
  if (text === null) return new Map()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(data) || data['version'] !== VISIBILITY_FILE_VERSION) return null
  const accounts = data['accounts']
  if (!Array.isArray(accounts)) return null
  const file: VisibilityFile = new Map()
  for (const entry of accounts) {
    if (!isPlainObject(entry)) return null
    const { host, login } = entry
    if (typeof host !== 'string' || !knownHost(host)) return null
    if (typeof login !== 'string' || !knownLogin(login)) return null
    const ignored = rulesOf(entry['ignored'], itemName, IGNORED_LIMIT)
    const hidden = rulesOf(entry['hidden'], safeRepository, HIDDEN_LIMIT)
    const key = visibilityAccountKey({ host, login })
    if (ignored === null || hidden === null || file.has(key)) return null
    file.set(key, { ignored, hidden })
  }
  return file
}

/** The file's text: accounts without rules are left out. */
export function visibilityFileText(file: VisibilityFile): string {
  const accounts = [...file].flatMap(([key, rules]) => {
    if (rules.ignored.length === 0 && rules.hidden.length === 0) return []
    const [host = '', login = ''] = key.split(' ')
    return [{ host, login, ignored: rules.ignored, hidden: rules.hidden }]
  })
  return `${JSON.stringify({ version: VISIBILITY_FILE_VERSION, accounts })}\n`
}

/** The account's rules as the window gets them: none can be told when the file can't. */
export const visibilityOf = (
  file: VisibilityFile | null,
  account: GitHubAccount
): AttentionVisibility =>
  file === null
    ? { status: 'unreadable' }
    : { status: 'ready', ...(file.get(visibilityAccountKey(account)) ?? NO_RULES) }

export type VisibilityChange =
  | { change: 'ignore'; key: string; id: string }
  | { change: 'hide'; repository: string; id: string }
  | { change: 'restore'; id: string }
  | { change: 'show'; id: string }

/** A request's change, when it is one in the shape kept: nothing shaped like a credential. */
export function visibilityChangeOf(request: unknown): VisibilityChange | null {
  if (!isPlainObject(request)) return null
  const { change, id } = request
  if (!safeNodeId(id)) return null
  if (change === 'restore' || change === 'show') return { change, id }
  if (change === 'ignore') {
    const { key } = request
    return typeof key === 'string' && key.length <= 300 ? { change, key, id } : null
  }
  if (change === 'hide') {
    const { repository } = request
    return safeRepository(repository) ? { change, repository, id } : null
  }
  return null
}

export type ChangedRules =
  | { status: 'done'; rules: VisibilityRules }
  | { status: 'changed' }
  | { status: 'invalid'; message: string }

const without = (rules: readonly VisibilityRule[], id: string): VisibilityRule[] =>
  rules.filter((rule) => rule.id !== id)

/**
 * The account's rules after `change`, judged on what main read for it (`listing`), never on what
 * the window says: an item is ignored, and a repository hidden, only as listed now under the name
 * and id the window was shown. A rule is restored by its id, listed or not.
 */
export function changedRules(
  rules: VisibilityRules,
  change: VisibilityChange,
  account: GitHubAccount,
  listing: RepositoryListing
): ChangedRules {
  if (change.change === 'restore') {
    if (!rules.ignored.some((rule) => rule.id === change.id)) return { status: 'changed' }
    return { status: 'done', rules: { ...rules, ignored: without(rules.ignored, change.id) } }
  }
  if (change.change === 'show') {
    if (!rules.hidden.some((rule) => rule.id === change.id)) return { status: 'changed' }
    return { status: 'done', rules: { ...rules, hidden: without(rules.hidden, change.id) } }
  }
  if (change.change === 'ignore') {
    const item = listing.items.find((each) => each.key === change.key)
    // Another item under the key now, or one read before ids were kept: nothing is guessed.
    if (item === undefined || item.id === null || item.id !== change.id)
      return { status: 'changed' }
    const name = `${item.repository}#${item.number}`
    if (item.host !== account.host || !itemName(name)) return { status: 'changed' }
    const others = without(rules.ignored, item.id)
    if (others.length >= IGNORED_LIMIT)
      return {
        status: 'invalid',
        message: `At most ${IGNORED_LIMIT} items can be ignored. Restore some under Ignored and hidden first.`
      }
    return { status: 'done', rules: { ...rules, ignored: [...others, { id: item.id, name }] } }
  }
  const listed = repositoryIdOf(listing, change.repository)
  if (listed === null || listed.id !== change.id) return { status: 'changed' }
  const others = without(rules.hidden, change.id)
  if (others.length >= HIDDEN_LIMIT)
    return {
      status: 'invalid',
      message: `At most ${HIDDEN_LIMIT} repositories can be hidden. Show some again under Ignored and hidden first.`
    }
  return {
    status: 'done',
    rules: { ...rules, hidden: [...others, { id: listed.id, name: listed.repository }] }
  }
}
