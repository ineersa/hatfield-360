import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import {
  type PublishedRelease,
  RELEASE_NOTES_LIMIT,
  RELEASE_PAGE_LIMIT,
  RELEASE_PAGE_SIZE,
  type ReleaseHistory
} from '../../shared/release-history-api'
import { publishedRelease } from './default-branch-health'
import { safeCursor } from './authored-issues'
import { safeRepository } from './github-text'
import { kept, redactedText, type Shape } from './pull-request-attention'
import { positive } from './repository-rest'

const REPOSITORY = 'databaseId nameWithOwner isArchived'

/**
 * One page of a repository's releases, most recently created first: GitHub can't order them by
 * when they were published. Only what a list shows: no notes, assets or authors.
 */
export const RELEASES_QUERY = `query($owner:String!,$name:String!,$after:String){viewer{login} repository(owner:$owner,name:$name){${REPOSITORY} releases(first:${RELEASE_PAGE_SIZE},after:$after,orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{databaseId tagName name isDraft isPrerelease publishedAt url}}}}`

/** One listed release again, by its tag, with its notes as written (Markdown, not GitHub's HTML). */
export const NOTES_QUERY = `query($owner:String!,$name:String!,$tag:String!){viewer{login} repository(owner:$owner,name:$name){${REPOSITORY} release(tagName:$tag){databaseId tagName name isDraft isPrerelease publishedAt url description}}}`

/** What a read is for: the account it is made as and the repository, by name and, once read, by ID. */
export type ReleaseRead = {
  account: GitHubAccount
  /** `owner/repo`. */
  repository: string
  /** GitHub's numeric repository ID from the first page; null before it. */
  repositoryId: number | null
}

/**
 * Why an answer is refused: GitHub answered for another account; the repository isn't readable,
 * is another one than first read, or is archived; the release isn't the one listed (gone, made a
 * draft or changed); or the answer is in a form this app doesn't know.
 */
export type ReleaseRefusal =
  | 'account'
  | 'inaccessible'
  | 'moved'
  | 'archived'
  | 'changed'
  | 'unknown-form'

type Refused = { refused: ReleaseRefusal }

/** Where a page leaves the listing: at its end, before a next page, or with paging that won't go on. */
type PageNext = { kind: 'end' } | { kind: 'cursor'; cursor: string } | { kind: 'stalled' }

export type ReleasesPage = {
  repositoryId: number
  /** The page's published releases, drafts and releases without a date left out unsaid. */
  releases: PublishedRelease[]
  /** Published releases in a form this app doesn't show. */
  unreadable: number
  /**
   * The IDs of the page's releases not shown (drafts, undated, unreadable): only to tell that a
   * release listed changed since; never kept, counted or passed on.
   */
  withheld: number[]
  next: PageNext
}

/** A repository's listing as main keeps it: its cursor never leaves main. */
export type ReleaseListing = {
  repositoryId: number
  history: ReleaseHistory
  /** Where the next page starts; null when {@link ReleaseHistory.end} says no more is read. */
  cursor: string | null
  /** Every cursor GitHub gave: one given again would read the same releases again. */
  cursors: string[]
}

/** A release's fields as kept to be judged: names made safe, nothing else of it. */
const RELEASE: Shape = {
  databaseId: 'value',
  tagName: 'value',
  name: 'text',
  isDraft: 'value',
  isPrerelease: 'value',
  publishedAt: 'value',
  url: 'value'
}

/** The answer's repository, when it is the one asked for as the account asked, readable and active. */
function repositoryOf(
  json: string,
  read: ReleaseRead
): { repository: Record<string, unknown>; id: number; page: string } | Refused {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return { refused: 'unknown-form' }
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(data) || !isPlainObject(viewer) || typeof viewer['login'] !== 'string')
    return { refused: 'unknown-form' }
  if (viewer['login'] !== read.account.login) return { refused: 'account' }
  const repository = data['repository']
  if (repository === null) return { refused: 'inaccessible' }
  // GitHub's errors beside its data leave that data partial: it is never taken as the whole.
  const errors = isPlainObject(value) ? value['errors'] : undefined
  if (!isPlainObject(repository) || !(errors === undefined || errors === null))
    return { refused: 'unknown-form' }
  const { databaseId, nameWithOwner, isArchived } = repository
  if (!positive(databaseId) || !safeRepository(nameWithOwner) || typeof isArchived !== 'boolean')
    return { refused: 'unknown-form' }
  if (
    nameWithOwner.toLowerCase() !== read.repository.toLowerCase() ||
    (read.repositoryId !== null && databaseId !== read.repositoryId)
  )
    return { refused: 'moved' }
  if (isArchived) return { refused: 'archived' }
  return { repository, id: databaseId, page: `https://${read.account.host}/${nameWithOwner}` }
}

/** Whether two reads of a release say the same of it. */
const sameRelease = (a: PublishedRelease, b: PublishedRelease): boolean =>
  a.id === b.id &&
  a.tag === b.tag &&
  a.name === b.name &&
  a.publishedAt === b.publishedAt &&
  a.url === b.url &&
  a.prerelease === b.prerelease

type Listed =
  | { kind: 'published'; release: PublishedRelease }
  /** A draft or undated release, skipped unsaid; or one in a form this app doesn't know. */
  | { kind: 'skipped' | 'unreadable'; id: number | null }

/**
 * A release of an answer, or why it isn't shown: a draft or undated one is skipped unsaid; one
 * whose flags, ID, tag or date aren't in a form this app knows is unreadable. Either keeps only
 * its ID, to tell a release listed that changed.
 */
function listedRelease(node: unknown, page: string): Listed {
  if (!isPlainObject(node)) return { kind: 'unreadable', id: null }
  const id = positive(node['databaseId']) ? node['databaseId'] : null
  // Only a release GitHub says is a draft, or published without a date, goes unsaid.
  const { isDraft, publishedAt } = node
  if (isDraft === true || (isDraft === false && publishedAt === null))
    return { kind: 'skipped', id }
  const release = kept(node, RELEASE)
  const published = isPlainObject(release) ? publishedRelease(release, page) : null
  return published === null || id === null
    ? { kind: 'unreadable', id }
    : { kind: 'published', release: { ...published, id } }
}

/** One page of {@link RELEASES_QUERY}'s answer for `read`, or why it is refused. */
export function releasesPage(json: string, read: ReleaseRead): ReleasesPage | Refused {
  const answer = repositoryOf(json, read)
  if ('refused' in answer) return answer
  const connection = answer.repository['releases']
  const pageInfo = isPlainObject(connection) ? connection['pageInfo'] : null
  const nodes: unknown = isPlainObject(connection) ? connection['nodes'] : null
  if (
    !isPlainObject(pageInfo) ||
    typeof pageInfo['hasNextPage'] !== 'boolean' ||
    !Array.isArray(nodes) ||
    nodes.length > RELEASE_PAGE_SIZE
  )
    return { refused: 'unknown-form' }
  const releases: PublishedRelease[] = []
  const withheld: number[] = []
  let unreadable = 0
  const listed: unknown[] = nodes
  for (const node of listed) {
    const release = listedRelease(node, answer.page)
    if (release.kind === 'published') releases.push(release.release)
    else {
      if (release.kind === 'unreadable') unreadable++
      if (release.id !== null) withheld.push(release.id)
    }
  }
  const cursor = pageInfo['endCursor']
  return {
    repositoryId: answer.id,
    releases,
    unreadable,
    withheld,
    next: !pageInfo['hasNextPage']
      ? { kind: 'end' }
      : safeCursor(cursor)
        ? { kind: 'cursor', cursor }
        : { kind: 'stalled' }
  }
}

/** Newest published first; the same moment by the later ID first, so the order never wavers. */
const newestPublished = (a: PublishedRelease, b: PublishedRelease): number =>
  b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id

/**
 * The listing with one more page read: each release once by ID, ordered by when it was published.
 * A release listed again exactly as before shows once, and says GitHub's list moved between pages;
 * one listed again otherwise (another tag, name, date or status, now a draft, undated or unknown)
 * is `changed`: nothing read before holds. It ends when GitHub listed them all, at
 * {@link RELEASE_PAGE_LIMIT} pages, or when GitHub's paging gives no cursor or one given before; a
 * page without any release shown doesn't end it.
 */
export function listingAfter(
  listing: ReleaseListing | null,
  page: ReleasesPage
): ReleaseListing | 'changed' {
  const known = new Map((listing?.history.releases ?? []).map((each) => [each.id, each]))
  let repeated = listing?.history.repeated ?? false
  for (const release of page.releases) {
    const before = known.get(release.id)
    if (before === undefined) known.set(release.id, release)
    else if (sameRelease(before, release)) repeated = true
    else return 'changed'
  }
  if (page.withheld.some((id) => known.has(id))) return 'changed'
  const pagesRead = (listing?.history.pagesRead ?? 0) + 1
  const seen = listing?.cursors ?? []
  const next = page.next
  const end =
    next.kind === 'end'
      ? 'all-read'
      : next.kind === 'stalled' || seen.includes(next.cursor)
        ? 'stalled'
        : pagesRead >= RELEASE_PAGE_LIMIT
          ? 'page-limit'
          : null
  const cursor = end === null && next.kind === 'cursor' ? next.cursor : null
  return {
    repositoryId: page.repositoryId,
    history: {
      releases: [...known.values()].toSorted(newestPublished),
      pagesRead,
      end,
      unreadable: (listing?.history.unreadable ?? 0) + page.unreadable,
      repeated
    },
    cursor,
    cursors: cursor === null ? seen : [...seen, cursor]
  }
}

/** A listed release's notes, made safe, then cut at {@link RELEASE_NOTES_LIMIT}. */
export type ReleaseNotes = { notes: string; truncated: boolean }

/**
 * The notes of {@link NOTES_QUERY}'s answer, when it is still the release `listed` as read for
 * `read` (the repository's ID known): published, with the same ID, tag, name, link, publication
 * and prerelease status. Credentials and link query strings are taken out before the notes are cut.
 */
export function releaseNotes(
  json: string,
  read: ReleaseRead & { repositoryId: number },
  listed: PublishedRelease
): ReleaseNotes | Refused {
  const answer = repositoryOf(json, read)
  if ('refused' in answer) return answer
  const node = answer.repository['release']
  if (node === null) return { refused: 'changed' }
  if (!isPlainObject(node)) return { refused: 'unknown-form' }
  const release = listedRelease(node, answer.page)
  if (release.kind === 'unreadable') return { refused: 'unknown-form' }
  if (release.kind !== 'published' || !sameRelease(release.release, listed))
    return { refused: 'changed' }
  const description = node['description']
  if (description !== null && typeof description !== 'string') return { refused: 'unknown-form' }
  const clean = redactedText(description ?? '', RELEASE_NOTES_LIMIT + 1)
  return {
    notes: clean.slice(0, RELEASE_NOTES_LIMIT),
    truncated: clean.length > RELEASE_NOTES_LIMIT
  }
}
