import {
  ATTENTION_REASONS,
  type AttentionGroup,
  type AttentionItem,
  type AttentionMarks,
  type AttentionReason,
  type AttentionSource,
  type AttentionTriage,
  type AttentionView,
  type AuthoredIssue,
  type GitHubAccount,
  type IncomingOverview
} from './github-attention-api'

/**
 * Queue order within a group: the more pressing reason, then the latest activity, then host,
 * repository and number.
 */
export function compareAttention(a: AttentionItem, b: AttentionItem): number {
  return (
    ATTENTION_REASONS.indexOf(a.reason) - ATTENTION_REASONS.indexOf(b.reason) ||
    b.activityAt.localeCompare(a.activityAt) ||
    a.host.localeCompare(b.host) ||
    a.repository.toLowerCase().localeCompare(b.repository.toLowerCase()) ||
    a.number - b.number
  )
}

const NEEDS_YOU: readonly AttentionReason[] = [
  'changes-requested',
  'new-reply',
  'new-issue',
  'checks-failing',
  'conflicts',
  'recent-issue'
]

/** Waiting items with nothing new from a person or a commit for this long are Quiet. */
const QUIET_AFTER_MS = 14 * 24 * 60 * 60 * 1000

/**
 * Where an item belongs at `now`: what needs the user never goes quiet, however old; an issue that
 * may be a workflow task is apart, whatever its reason, and never counts as needing the user.
 */
export function attentionGroup(item: AttentionItem, now: number): AttentionGroup {
  if (item.kind === 'issue' && item.workflow === 'uncertain') return 'uncertain'
  if (NEEDS_YOU.includes(item.reason)) return 'needs-you'
  return now - Date.parse(item.activityAt) >= QUIET_AFTER_MS ? 'quiet' : 'waiting'
}

/**
 * Whether an item set aside with `seen` has something new: a newer response from another person, a
 * new request for changes, a check failing that wasn't failing then (a re-run is a new run), or a
 * conflict. Checks turning green or a request being withdrawn don't bring it back.
 */
function resurfaced(seen: AttentionMarks, current: AttentionMarks): boolean {
  return (
    (current.responseAt !== null &&
      (seen.responseAt === null || current.responseAt > seen.responseAt)) ||
    current.changeRequests.some((id) => !seen.changeRequests.includes(id)) ||
    current.failingChecks.some((id) => !seen.failingChecks.includes(id)) ||
    (current.conflicting && !seen.conflicting)
  )
}

/** Whether triage keeps the item out of the queue at `now`: set aside, not expired, nothing new since. */
export function setAside(
  triage: AttentionTriage | undefined,
  item: AttentionItem,
  now: number
): boolean {
  if (triage === undefined) return false
  if (triage.until !== null && Date.parse(triage.until) <= now) return false
  return !resurfaced(triage.marks, item.marks)
}

const SNOOZE_HOUR = 9

/** When a snooze chosen at `now` ends: 9:00 the next morning, or a week later at 9:00, local time. */
export function snoozeUntil(choice: 'tomorrow' | 'week', now: Date): string {
  const until = new Date(now)
  until.setDate(until.getDate() + (choice === 'tomorrow' ? 1 : 7))
  until.setHours(SNOOZE_HOUR, 0, 0, 0)
  return until.toISOString()
}

/** Which part of the queue is shown: everything, the workspace's repositories or one repository. */
export type QueueScope =
  | { kind: 'all' }
  | { kind: 'workspace' }
  /** `host/owner/repo`. */
  | { kind: 'repository'; repository: string }

/** Which kinds of item are shown: everything, the account's pull requests, or incoming issues. */
export type ItemFilter = 'all' | 'pull-requests' | 'issues'

const KINDS: Record<ItemFilter, readonly AttentionItem['kind'][]> = {
  all: ['pull-request', 'issue'],
  'pull-requests': ['pull-request'],
  issues: ['issue']
}

/** What scope and search go by: pull requests, incoming issues and the user's own alike. */
type Listed = Pick<AttentionItem, 'host' | 'repository' | 'number' | 'title'>

/** `host/owner/repo` of an item, as workspace repositories and repository filters name it. */
export const repositoryOf = (item: Listed): string => `${item.host}/${item.repository}`

/** What tells `host/owner/repo` apart from other repositories: GitHub names ignore case. */
export const repositoryIdentity = (repository: string): string => repository.toLowerCase()

/** Whether `host/owner/repo` is one of the workspace's: GitHub names ignore case. */
export function inWorkspace(repository: string, workspaceRepositories: readonly string[]): boolean {
  const name = repositoryIdentity(repository)
  return workspaceRepositories.some((each) => repositoryIdentity(each) === name)
}

function inScope(
  item: Listed,
  scope: QueueScope,
  workspaceRepositories: readonly string[]
): boolean {
  if (scope.kind === 'all') return true
  if (scope.kind === 'workspace') return inWorkspace(repositoryOf(item), workspaceRepositories)
  return inWorkspace(repositoryOf(item), [scope.repository])
}

/** Whether two scopes are the same: a repository however its name is cased. */
export const sameScope = (a: QueueScope, b: QueueScope): boolean =>
  a.kind === b.kind &&
  (a.kind !== 'repository' ||
    (b.kind === 'repository' && inWorkspace(a.repository, [b.repository])))

/** Matches the title, the repository, `#number` or `repo#number`, ignoring case. */
function matchesQuery(item: Listed, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const text =
    `${item.title} ${item.repository} #${item.number} ${item.repository.split('/')[1] ?? ''}#${item.number}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

/** What was read for an account that names repositories: its items, and those it owns or tracks. */
export type RepositoryListing = {
  items: readonly AttentionItem[]
  incoming: Pick<IncomingOverview, 'owned' | 'repositories'>
}

/** A repository an account's listing names: as first spelled, every id read for it, and why. */
export type ListedRepository = {
  repository: string
  ids: Set<string | null>
  owned: boolean
  tracked: boolean
  pullRequests: boolean
  issues: boolean
}

/** One account's listing, indexed once: its repositories by {@link repositoryIdentity}, and what each id is called now. */
type ListingIndex = {
  repositories: Map<string, ListedRepository>
  names: Map<string, ListedName>
}

/** What an id of the account's listing is called now; an item's key too. */
export type ListedName = { name: string; title: string | null; key: string | null }

/** Each listing's index, built once: sources are replaced, never changed, when anything is read. */
const indexes = new WeakMap<RepositoryListing, ListingIndex>()

function indexOf(listing: RepositoryListing): ListingIndex {
  const known = indexes.get(listing)
  if (known !== undefined) return known
  const repositories = new Map<string, ListedRepository>()
  const add = (
    repository: string,
    id: string | null,
    why: Partial<Omit<ListedRepository, 'repository' | 'ids'>>
  ): void => {
    const key = repositoryIdentity(repository)
    const listed = repositories.get(key) ?? {
      repository,
      ids: new Set<string | null>(),
      owned: false,
      tracked: false,
      pullRequests: false,
      issues: false
    }
    listed.ids.add(id)
    repositories.set(key, { ...listed, ...why, ids: listed.ids })
  }
  const names = new Map<string, ListedName>()
  for (const item of listing.items) {
    add(
      item.repository,
      item.repositoryId,
      item.kind === 'issue' ? { issues: true } : { pullRequests: true }
    )
    if (item.id !== null)
      names.set(item.id, {
        name: `${item.repository}#${item.number}`,
        title: item.title,
        key: item.key
      })
  }
  for (const each of listing.incoming.repositories)
    add(each.repository, each.id, each.tracked ? { tracked: true } : {})
  for (const each of listing.incoming.owned) add(each.repository, each.id, { owned: true })
  for (const { repository, ids } of repositories.values())
    for (const id of ids)
      if (id !== null && !names.has(id)) names.set(id, { name: repository, title: null, key: null })
  const index = { repositories, names }
  indexes.set(listing, index)
  return index
}

/** What an account's Attention leaves out, by GitHub's ids: none when its rules can't be read. */
type LeftOut = { items: ReadonlySet<string>; repositories: ReadonlySet<string> }

const NOTHING_LEFT_OUT: LeftOut = { items: new Set(), repositories: new Set() }
const leftOuts = new WeakMap<AttentionSource['visibility'], LeftOut>()

function leftOut(source: Pick<AttentionSource, 'visibility'>): LeftOut {
  const { visibility } = source
  if (visibility.status !== 'ready') return NOTHING_LEFT_OUT
  const known = leftOuts.get(visibility)
  if (known !== undefined) return known
  const out = {
    items: new Set(visibility.ignored.map((rule) => rule.id)),
    repositories: new Set(visibility.hidden.map((rule) => rule.id))
  }
  leftOuts.set(visibility, out)
  return out
}

/**
 * The account's items Attention shows: not ignored, and not of a hidden repository, matched by
 * GitHub's ids. An item read before ids were kept matches no rule: nothing is hidden by name.
 */
export function shownItems(source: Pick<AttentionSource, 'items' | 'visibility'>): AttentionItem[] {
  const out = leftOut(source)
  if (out.items.size === 0 && out.repositories.size === 0) return [...source.items]
  return source.items.filter(
    (item) =>
      !(item.id !== null && out.items.has(item.id)) &&
      !(item.repositoryId !== null && out.repositories.has(item.repositoryId))
  )
}

/**
 * Whether the account's saved rules may leave the item out but can't be checked for it: rules of a
 * kind exist and the item lacks the id they match by (read before ids were kept), or the rules
 * can't be read. Shown, never briefed: nothing is matched by name.
 */
export function unresolvedItem(
  source: Pick<AttentionSource, 'visibility'>,
  item: AttentionItem
): boolean {
  const { visibility } = source
  if (visibility.status !== 'ready') return true
  return (
    (visibility.ignored.length > 0 && item.id === null) ||
    (visibility.hidden.length > 0 && item.repositoryId === null)
  )
}

/** `owner/repo` as the account's listing names it, with every id read for it and why it is listed. */
export const listedRepository = (
  listing: RepositoryListing,
  repository: string
): ListedRepository | undefined => indexOf(listing).repositories.get(repositoryIdentity(repository))

/**
 * The one id `owner/repo` is listed under now, with its name as listed. Null when it isn't
 * listed, or is listed without an id (read before ids were kept) or with two (one renamed and
 * another made in its place): nothing is guessed by name; a read tells them apart.
 */
export function repositoryIdOf(
  listing: RepositoryListing,
  repository: string
): { id: string; repository: string } | null {
  const listed = listedRepository(listing, repository)
  const [id] = listed?.ids ?? []
  return listed === undefined || listed.ids.size !== 1 || typeof id !== 'string'
    ? null
    : { id, repository: listed.repository }
}

/** The id `owner/repo` is hidden from the account's Attention by, when an id listed for it is; else null. */
export function hiddenRepositoryId(
  source: Pick<AttentionSource, 'items' | 'incoming' | 'visibility'>,
  repository: string
): string | null {
  const ids = listedRepository(source, repository)?.ids ?? []
  const { repositories } = leftOut(source)
  return [...ids].find((id) => id !== null && repositories.has(id)) ?? null
}

/**
 * The name each id of the account's listing has now: `owner/repo#number` for an item (with its
 * title), `owner/repo` for a repository. What a rule shows when its id is listed.
 */
export const currentNames = (
  source: Pick<AttentionSource, 'items' | 'incoming'>
): ReadonlyMap<string, ListedName> => indexOf(source).names

export type QueueEntry = { item: AttentionItem; account: AttentionSource['account'] }

export type QueueGroups = Record<AttentionGroup | 'set-aside', QueueEntry[]>

/**
 * Every account's items of the kinds shown, in the scope, that match the query: by group, set-aside
 * ones apart, most pressing first.
 */
export function queueGroups(
  sources: readonly AttentionSource[],
  scope: QueueScope,
  filter: ItemFilter,
  query: string,
  workspaceRepositories: readonly string[],
  now: number
): QueueGroups {
  const groups: QueueGroups = {
    'needs-you': [],
    waiting: [],
    quiet: [],
    uncertain: [],
    'set-aside': []
  }
  for (const source of sources)
    for (const item of shownItems(source)) {
      if (!KINDS[filter].includes(item.kind)) continue
      if (!inScope(item, scope, workspaceRepositories) || !matchesQuery(item, query)) continue
      const group = setAside(source.triage[item.key], item, now)
        ? 'set-aside'
        : attentionGroup(item, now)
      groups[group].push({ item, account: source.account })
    }
  for (const entries of Object.values(groups))
    entries.sort((a, b) => compareAttention(a.item, b.item))
  return groups
}

/**
 * Whether a shown item counts: an issue the latest read didn't confirm shows, marked, but isn't
 * counted, as it may be closed or a task by now.
 */
export const counted = (item: AttentionItem): boolean => item.kind !== 'issue' || item.confirmed

/** A queue read this long ago is read again when the view opens. */
const STALE_AFTER_MS = 5 * 60_000

/** Whether a read was never made, or not for a while: what the views read again on opening. */
export const staleRead = (syncedAt: string | null, now: number): boolean =>
  syncedAt === null || now - Date.parse(syncedAt) > STALE_AFTER_MS

/**
 * Whether an account's pull requests or incoming issues were never read, or not for a while: each
 * is judged on its own, so a cache from before issues were read counts as unread.
 */
export const attentionStale = (sources: readonly AttentionSource[], now: number): boolean =>
  sources.some((source) =>
    [source.syncedAt, source.incoming.syncedAt].some((syncedAt) => staleRead(syncedAt, now))
  )

/** How many items of a repository need the user, named as its first item spells it. */
export type RepositoryCount = { repository: string; count: number }

/** Counts by {@link repositoryIdentity}: a repository once, however its items spell it. */
export type RepositoryCounts = Map<string, RepositoryCount>

function addCount(counts: RepositoryCounts, repository: string, count: number): void {
  const key = repositoryIdentity(repository)
  const known = counts.get(key)
  if (known === undefined) counts.set(key, { repository, count })
  else known.count += count
}

/**
 * How many items need the user, by repository: what the side panel counts. Ignored items and
 * hidden repositories add nothing, not even a repository to list.
 */
export function needsYouByRepository(
  sources: readonly AttentionSource[],
  now: number
): RepositoryCounts {
  const counts: RepositoryCounts = new Map()
  for (const source of sources)
    for (const item of shownItems(source)) {
      const needed =
        attentionGroup(item, now) === 'needs-you' &&
        counted(item) &&
        !setAside(source.triage[item.key], item, now)
          ? 1
          : 0
      addCount(counts, repositoryOf(item), needed)
    }
  return counts
}

/** Counts of several accounts as one, each repository named as the first counts spell it. */
export function mergedCounts(each: readonly RepositoryCounts[]): RepositoryCounts {
  const counts: RepositoryCounts = new Map()
  for (const accountCounts of each)
    for (const { repository, count } of accountCounts.values()) addCount(counts, repository, count)
  return counts
}

/** The count of `host/owner/repo`, however it spells its name. */
export const countOf = (counts: ReadonlyMap<string, RepositoryCount>, repository: string): number =>
  counts.get(repositoryIdentity(repository))?.count ?? 0

/** The sum of what a scope counts: everything, the workspace's repositories or one repository. */
export function scopeCount(
  counts: ReadonlyMap<string, RepositoryCount>,
  scope: QueueScope,
  workspaceRepositories: readonly string[]
): number {
  if (scope.kind === 'repository') return countOf(counts, scope.repository)
  return [...counts.values()]
    .filter(
      ({ repository }) => scope.kind === 'all' || inWorkspace(repository, workspaceRepositories)
    )
    .reduce((sum, { count }) => sum + count, 0)
}

/**
 * The repositories a side panel lists, each once however it is spelled, in the order given: those
 * with something counted, or all of them when browsing; and the one picked when it isn't listed.
 */
export function listedRepositories(
  repositories: readonly string[],
  counts: ReadonlyMap<string, RepositoryCount>,
  scope: QueueScope,
  browsing: boolean
): { listed: string[]; picked: string | null } {
  const seen = new Set<string>()
  const unique = repositories.filter((repository) => {
    const identity = repositoryIdentity(repository)
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
  const listed = unique.filter((repository) => browsing || countOf(counts, repository) > 0)
  const picked =
    unique.find((repository) => sameScope(scope, { kind: 'repository', repository })) ?? null
  return { listed, picked: picked === null || listed.includes(picked) ? null : picked }
}

export type AuthoredEntry = { item: AuthoredIssue; account: GitHubAccount }

/**
 * Which of the user's own issues show in the scope, with workflow tasks hidden or not, that match
 * the search; and how many each of those hid, in that order, so an empty list can say why.
 */
export function authoredShown(
  entries: readonly AuthoredEntry[],
  scope: QueueScope,
  hideTasks: boolean,
  query: string,
  workspaceRepositories: readonly string[]
): { shown: AuthoredEntry[]; outOfScope: number; tasks: number; unmatched: number } {
  const shown: AuthoredEntry[] = []
  let outOfScope = 0
  let tasks = 0
  let unmatched = 0
  for (const entry of entries)
    if (!inScope(entry.item, scope, workspaceRepositories)) outOfScope++
    else if (hideTasks && entry.item.workflow === 'task') tasks++
    else if (!matchesQuery(entry.item, query)) unmatched++
    else shown.push(entry)
  shown.sort(
    (a, b) =>
      b.item.updatedAt.localeCompare(a.item.updatedAt) ||
      a.item.key.toLowerCase().localeCompare(b.item.key.toLowerCase())
  )
  return { shown, outOfScope, tasks, unmatched }
}

/** `scope`, unless it names a repository none of `repositories` is: then every repository. */
export const keptScope = (scope: QueueScope, repositories: readonly string[]): QueueScope =>
  scope.kind === 'repository' && !inWorkspace(scope.repository, repositories)
    ? { kind: 'all' }
    : scope

/** The verified accounts a view was read for, as one key; null when it confirms none. */
export const viewersOf = (view: AttentionView | null): string | null =>
  view?.status === 'ready' && view.sources.length > 0
    ? view.sources
        .map(({ account }) => `${account.host} ${account.login}`)
        .toSorted()
        .join('\n')
    : null

/** What of Created by me is the user's own private choice: its search and its narrowing. */
export type AuthoredPrivacy = {
  /** The verified accounts its search and narrowing were made under; null before any. */
  viewers: string | null
  query: string
  scope: QueueScope
  /** The scope given back on leaving Created by me. */
  scopeBefore: QueueScope | null
}

/**
 * Created by me's search and narrowing once a view is applied. Kept only under the exact same
 * verified accounts (host and login, all of them): any loss or change, a view confirming none
 * included, clears the search and every narrowing to a repository the other views don't list.
 * Under the same accounts, a narrowing to a repository only Created by me lists is kept while
 * its listings are read again (`settled` false), and only while they still list it after.
 */
export function authoredPrivacy(
  before: AuthoredPrivacy,
  view: AttentionView | null,
  /** `host/owner/repo` the other views list. */
  ordinary: readonly string[],
  /** `host/owner/repo` of the listings of Created by me as they are now. */
  own: readonly string[],
  settled: boolean
): AuthoredPrivacy {
  const viewers = viewersOf(view)
  const scopeBefore = before.scopeBefore === null ? null : keptScope(before.scopeBefore, ordinary)
  if (viewers === null || (before.viewers !== null && before.viewers !== viewers))
    return { viewers, query: '', scope: keptScope(before.scope, ordinary), scopeBefore }
  return {
    viewers,
    query: before.query,
    scope: settled ? keptScope(before.scope, [...ordinary, ...own]) : before.scope,
    scopeBefore
  }
}

/** Which accounts a view confirms, in any order; what isn't a ready view names its status. */
const confirmedKey = (view: AttentionView | null): string =>
  view === null
    ? 'none'
    : view.status === 'ready'
      ? view.sources
          .map(({ account }) => `${account.host} ${account.login}`)
          .toSorted()
          .join(',')
      : view.status

/** The accounts a view confirmed, and how many times they changed. */
export type ConfirmedIdentity = { key: string; generation: number }

/**
 * The identity after `view` is applied: a new generation whenever the confirmed accounts differ,
 * so an account lost and confirmed again is a new one. What was asked for under another generation
 * is never applied.
 */
export function nextIdentity(
  identity: ConfirmedIdentity,
  view: AttentionView | null
): ConfirmedIdentity {
  const key = confirmedKey(view)
  return key === identity.key ? identity : { key, generation: identity.generation + 1 }
}
