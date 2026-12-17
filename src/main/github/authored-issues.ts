import {
  AUTHORED_LIMIT,
  AUTHORED_MAX_PAGES,
  type AuthoredIssue,
  type AuthoredListing,
  type AuthoredState,
  type GitHubAccount
} from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { taskExcerpt } from '../tasks/task-board'
import { credentialFreeText, safeRepository } from './github-text'
import { ISSUE_VALUES, issueWorkflow, REPOSITORY_FIELDS } from './incoming-issues'
import { redactedText } from './pull-request-attention'

/** Issues read per page of Created by me. */
export const AUTHORED_PAGE = 25

/**
 * One page of the issues the signed-in account opened, anywhere: the search names the viewer as
 * the issue's author (`@me`), never a commenter, assignee or pull request author.
 */
export const AUTHORED_QUERY = `query($q:String!,$after:String){viewer{login}search(type:ISSUE,query:$q,first:${AUTHORED_PAGE},after:$after){issueCount pageInfo{hasNextPage endCursor}nodes{__typename ...on Issue{number title body state updatedAt author{login}comments{totalCount}repository{nameWithOwner ${REPOSITORY_FIELDS}}issueFieldValues(first:20){${ISSUE_VALUES}}}}}}`

/** The search {@link AUTHORED_QUERY} runs: issues only, the viewer's own, in the state asked. */
export const authoredSearch = (state: AuthoredState): string =>
  `is:issue author:@me state:${state} sort:updated-desc`

const text = (value: unknown): value is string => typeof value === 'string'
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** GitHub keeps issue bodies up to this length: nothing longer is read for an excerpt. */
const BODY_LIMIT = 65_536

/** An instant as GitHub writes them, in UTC; anything else is no time at all. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

/**
 * `value` as a canonical ISO instant, when it is one as GitHub writes them and a real one: a day
 * past its month's end (`02-30`) isn't moved on to the next month. Null otherwise.
 */
export function instant(value: unknown): string | null {
  if (!text(value) || !INSTANT.test(value)) return null
  const time = Date.parse(value)
  if (Number.isNaN(time)) return null
  const canonical = new Date(time).toISOString()
  return canonical.slice(0, 19) === value.slice(0, 19) ? canonical : null
}

/** GitHub's page cursors: short, opaque, base64-like; one shaped like a credential is none. */
const CURSOR = /^[A-Za-z0-9+/=_-]{1,200}$/

/** A cursor fit to keep and pass back to `gh`: nothing else is ever sent on. */
export const safeCursor = (value: unknown): value is string =>
  text(value) && CURSOR.test(value) && credentialFreeText(value) === value

/** One page of the user's own issues, as {@link authoredPage} reads it. */
export type AuthoredPage = {
  /** How many GitHub's search counts, as it says: never adjusted for what was left out. */
  total: number
  next: string | null
  items: AuthoredIssue[]
  /** GitHub said there is more, with a cursor this app won't pass on: paging ends here. */
  cursorRefused: boolean
  /**
   * Results left out of this page: pull requests, issues GitHub wouldn't show here (null), by
   * another author or in the other state (its index lags), in a repository named like a credential
   * or in a form this app doesn't know, and repeats. Any makes the listing incomplete.
   */
  skipped: number
}

/** The login an answer was given for, when it names one. */
export function answeredLogin(json: string): string | null {
  try {
    const value: unknown = JSON.parse(json)
    const data = isPlainObject(value) ? value['data'] : null
    const viewer = isPlainObject(data) ? data['viewer'] : null
    const login = isPlainObject(viewer) ? viewer['login'] : null
    return text(login) ? login : null
  } catch {
    return null
  }
}

/**
 * One page of {@link AUTHORED_QUERY}'s answer for `account`: only issues the account opened,
 * made safe before anything is cut, each once (names ignore case), with a link built from what was
 * verified. `other-viewer` when another login answered; null when it isn't an answer or its count
 * or paging is malformed. A cursor this app won't pass on ends the listing, keeping the page.
 */
export function authoredPage(
  json: string,
  account: GitHubAccount,
  state: AuthoredState,
  /** How each repository's tasks are told apart, as Incoming tells them (see `classification`). */
  classify: (repository: string) => {
    fields: readonly string[]
    fieldsProblem: string | null
  }
): AuthoredPage | 'other-viewer' | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const search = isPlainObject(data) ? data['search'] : null
  if (!isPlainObject(viewer) || !text(viewer['login'])) return null
  if (viewer['login'] !== account.login) return 'other-viewer'
  if (!isPlainObject(search)) return null
  const { issueCount, pageInfo, nodes } = search
  if (!count(issueCount) || !isPlainObject(pageInfo) || !Array.isArray(nodes)) return null
  const { hasNextPage, endCursor } = pageInfo
  if (typeof hasNextPage !== 'boolean') return null
  const items: AuthoredIssue[] = []
  const seen = new Set<string>()
  let skipped = 0
  const wanted = state === 'open' ? 'OPEN' : 'CLOSED'
  for (const node of nodes) {
    const repository = isPlainObject(node) ? node['repository'] : null
    const name = isPlainObject(repository) ? repository['nameWithOwner'] : null
    const author = isPlainObject(node) ? node['author'] : null
    const comments = isPlainObject(node) ? node['comments'] : null
    const total = isPlainObject(comments) ? comments['totalCount'] : null
    const updatedAt = isPlainObject(node) ? instant(node['updatedAt']) : null
    const number = isPlainObject(node) ? node['number'] : null
    const key = `${account.host}/${String(name)}#${String(number)}`
    // Each issue stands alone: one left out leaves its neighbours readable.
    if (
      !isPlainObject(node) ||
      node['__typename'] !== 'Issue' ||
      !safeRepository(name) ||
      !count(number) ||
      number < 1 ||
      !text(node['title']) ||
      !text(node['body']) ||
      updatedAt === null ||
      !count(total) ||
      // The search names the author; one answered as someone else's is never shown as the user's.
      !isPlainObject(author) ||
      author['login'] !== account.login ||
      // Its index lags the issue: one closed or reopened since belongs to the other list.
      node['state'] !== wanted ||
      seen.has(key.toLowerCase())
    ) {
      skipped++
      continue
    }
    seen.add(key.toLowerCase())
    const { fields, fieldsProblem } = classify(name)
    items.push({
      key,
      host: account.host,
      repository: name,
      number,
      title: redactedText(node['title']),
      url: `https://${account.host}/${name}/issues/${number}`,
      state,
      updatedAt,
      // Made safe whole, then cut to its first paragraph.
      excerpt: taskExcerpt(redactedText(node['body'], BODY_LIMIT)),
      comments: total,
      workflow: issueWorkflow(repository, node['issueFieldValues'], fields, fieldsProblem)
    })
  }
  return {
    total: issueCount,
    next: hasNextPage && safeCursor(endCursor) ? endCursor : null,
    cursorRefused: hasNextPage && !safeCursor(endCursor),
    items,
    skipped
  }
}

/** An account's latest listing of its own issues, as main keeps it in memory. */
export type AuthoredSession = {
  listing: number
  state: AuthoredState
  items: AuthoredIssue[]
  total: number
  /** The cursor to continue from; null when GitHub has no more, or gave one already used. */
  next: string | null
  /** Every cursor given so far: one given again would read the same issues again. */
  cursors: string[]
  pages: number
  /** Results left out over every page read, repeats included. */
  skipped: number
  /** GitHub gave a cursor already used, or one this app won't pass on: what follows can't be told. */
  pagingStopped: boolean
  /** More issues were read than {@link AUTHORED_LIMIT}: those past it aren't kept. */
  overflow: boolean
  readAt: string
}

/**
 * The listing after reading `page`: the first page of a new listing (`before` null), or the next of
 * `before`. Issues already listed are repeats (names ignore case), never listed twice.
 */
export function continuedListing(
  before: AuthoredSession | null,
  page: AuthoredPage,
  listing: number,
  state: AuthoredState,
  readAt: string
): AuthoredSession {
  const earlier = before?.items ?? []
  const keys = new Set(earlier.map((each) => each.key.toLowerCase()))
  const fresh = page.items.filter((each) => !keys.has(each.key.toLowerCase()))
  const all = [...earlier, ...fresh]
  const cursors = before?.cursors ?? []
  const repeated = page.next !== null && cursors.includes(page.next)
  return {
    listing,
    state,
    items: all.slice(0, AUTHORED_LIMIT),
    total: page.total,
    next: repeated ? null : page.next,
    cursors: page.next === null || repeated ? cursors : [...cursors, page.next],
    pages: (before?.pages ?? 0) + 1,
    skipped: (before?.skipped ?? 0) + page.skipped + (page.items.length - fresh.length),
    pagingStopped: (before?.pagingStopped ?? false) || repeated || page.cursorRefused,
    overflow: (before?.overflow ?? false) || all.length > AUTHORED_LIMIT,
    readAt
  }
}

/** Whether the listing can be continued: GitHub has more, and neither limit is reached. */
export const continuable = (session: AuthoredSession): boolean =>
  session.next !== null &&
  session.items.length < AUTHORED_LIMIT &&
  session.pages < AUTHORED_MAX_PAGES

/**
 * What the renderer is told of a listing. Capped when this app's limits stop it while GitHub has
 * more; incomplete when anything was left out, a cursor came back, or what was read in full doesn't
 * add up to GitHub's count: then a zero is never a clean one.
 */
export function listingView(session: AuthoredSession): AuthoredListing {
  const more = continuable(session)
  const capped = session.overflow || (session.next !== null && !more)
  return {
    listing: session.listing,
    state: session.state,
    items: session.items,
    total: session.total,
    more,
    capped,
    incomplete:
      session.skipped > 0 ||
      session.pagingStopped ||
      (session.next === null && !capped && session.items.length !== session.total),
    skipped: session.skipped,
    readAt: session.readAt
  }
}
