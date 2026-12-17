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
  type GitHubAccount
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
    for (const item of source.items) {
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

/** How many items need the user, by repository: what the side panel counts. */
export function needsYouByRepository(
  sources: readonly AttentionSource[],
  now: number
): RepositoryCounts {
  const counts: RepositoryCounts = new Map()
  for (const source of sources)
    for (const item of source.items) {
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
