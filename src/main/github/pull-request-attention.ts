import { homedir } from 'node:os'
import { compareAttention } from '../../shared/github-attention'
import {
  RESPONSE_BODY_LIMIT,
  type AttentionActor,
  type AttentionChecks,
  type PullRequestItem,
  type AttentionReason,
  type AttentionResponse,
  type GitHubAccount
} from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { findGh, runGh } from '../git/review'
import { type CheckState, checksVerdict, runState, statusState } from './check-evidence'
import { credentialFreeText, safeNodeId, safeRepository } from './github-text'

/** github.com and `<tenant>.ghe.com`, the hosts the Git view's pull request actions know too. */
export const knownHost = (host: string): boolean =>
  (host === 'github.com' || /^[a-z0-9-]+\.ghe\.com$/.test(host)) &&
  credentialFreeText(host) === host

/** GitHub logins, with the underscore of managed users' ones. */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

/**
 * A login as gh confirms them; one read back from a file or answered by GitHub must be one too.
 * Nothing shaped like a credential is one, whatever GitHub allows: it is dropped, never kept.
 */
export const knownLogin = (login: string): boolean =>
  LOGIN.test(login) && credentialFreeText(login) === login

/**
 * A saved account entry of the GitHub view's file in the shape it keeps, with what is read of it
 * as such; null for an entry it drops as damaged.
 */
export function savedAccountOf(value: unknown): {
  host: string
  login: string
  syncedAt: string | null
  pages: string[]
  triage: Record<string, unknown>
} | null {
  if (!isPlainObject(value)) return null
  const { host, login, syncedAt, pages, triage } = value
  if (
    typeof host !== 'string' ||
    !knownHost(host) ||
    typeof login !== 'string' ||
    !knownLogin(login) ||
    (syncedAt !== null && typeof syncedAt !== 'string') ||
    !Array.isArray(pages) ||
    !pages.every((page) => typeof page === 'string') ||
    !isPlainObject(triage)
  )
    return null
  return { host, login, syncedAt, pages, triage }
}

const UNREADABLE_ACCOUNTS = 'gh reported its accounts in a form this app does not know.'

/**
 * The active accounts in `gh auth status --json hosts`, on hosts this app reads, that GitHub
 * confirmed. One gh couldn't confirm (offline, revoked) counts as none: what was read for it isn't
 * shown, as nothing says it is still the user's. Only hosts, logins and states are looked at.
 */
export function confirmedAccounts(json: string): GitHubAccount[] | { failed: string } {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return { failed: UNREADABLE_ACCOUNTS }
  }
  const hosts = isPlainObject(value) ? value['hosts'] : null
  if (!isPlainObject(hosts)) return { failed: UNREADABLE_ACCOUNTS }
  let unconfirmed = false
  const confirmed = Object.entries(hosts).flatMap(([host, entries]): GitHubAccount[] => {
    if (!knownHost(host) || !Array.isArray(entries)) return []
    const entry: unknown = entries.find((each) => isPlainObject(each) && each['active'] === true)
    if (!isPlainObject(entry)) return []
    const { login, state } = entry
    if (state === 'success' && typeof login === 'string' && knownLogin(login))
      return [{ host, login }]
    unconfirmed = true
    return []
  })
  return confirmed.length === 0 && unconfirmed
    ? {
        failed:
          'GitHub may be out of reach, or the sign-in no longer works, so nothing read before is shown.'
      }
    : confirmed
}

/**
 * The accounts `gh` is signed in to as active, on hosts this app reads, that GitHub confirmed just
 * now (see {@link confirmedAccounts}).
 */
export async function signedInAccounts(gh: string): Promise<GitHubAccount[] | { failed: string }> {
  const run = await runGh(gh, homedir(), ['auth', 'status', '--json', 'hosts'])
  if (run.exitCode !== 0 && run.exitCode !== 1)
    // gh's own output is never passed on: it can hold anything gh knows.
    return { failed: `gh auth status exited with ${run.exitCode ?? 'no code'}.` }
  return confirmedAccounts(run.stdout)
}

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

/** `gh`, when it confirms `account` is signed in now; null otherwise. */
export async function confirmedGh(account: GitHubAccount): Promise<string | null> {
  const gh = await findGh(homedir())
  const signedIn = gh === null ? [] : await signedInAccounts(gh)
  return gh !== null &&
    Array.isArray(signedIn) &&
    signedIn.some((each) => sameAccount(each, account))
    ? gh
    : null
}

/** The signed-in user's open pull requests in every repository, most recently updated first. */
export const ATTENTION_SEARCH = 'is:pr is:open author:@me archived:false sort:updated-desc'

/** Pull requests per page, and pages read: past these the queue says how many it left out. */
const ATTENTION_PAGE_SIZE = 50
export const ATTENTION_MAX_PAGES = 2

/** The GraphQL query for {@link attentionItems}; `q` is {@link ATTENTION_SEARCH}, `after` the page cursor. */
export const ATTENTION_QUERY = `query($q: String!, $after: String) {
  viewer { login }
  search(query: $q, type: ISSUE, first: ${ATTENTION_PAGE_SIZE}, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        id number title url isDraft createdAt
        repository { id nameWithOwner }
        reviewDecision mergeable
        commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state contexts(first: 50) { totalCount nodes {
          __typename
          ... on CheckRun { databaseId name conclusion }
          ... on StatusContext { id context state createdAt }
        } } } } } }
        latestOpinionatedReviews(first: 100) { totalCount nodes { databaseId state author { __typename login } } }
        comments(last: 10) { totalCount nodes { databaseId author { __typename login } body createdAt } }
        reviews(last: 10) { totalCount nodes { databaseId state author { __typename login } body submittedAt } }
        reviewThreads(last: 20) { totalCount nodes { comments(last: 3) { totalCount nodes { databaseId author { __typename login } body createdAt } } } }
      }
    }
  }
}`

/** The newest responses an item keeps for its details. */
const RESPONSES_KEPT = 15

const ROLLUP_STATES: Record<string, AttentionChecks['state']> = {
  SUCCESS: 'passing',
  FAILURE: 'failing',
  ERROR: 'failing',
  PENDING: 'running',
  EXPECTED: 'running'
}

/** What a link's `//` may follow: a scheme's colon, or what opens a protocol-relative one. */
const LINK_OPENERS = new Set([':', '(', '<', '[', '"', "'", '='])
/** Markdown's or prose's closing marks after a link: given back once its query is taken out. */
const LINK_CLOSERS = new Set([')', ']', '>', '"', "'", '.', ',', ';', ':', '!', '*', '_', '`', '~'])

/**
 * The word without the query string and fragment of the first link in it, whatever its path holds
 * (parentheses, brackets, an IPv6 host) and whatever its parameters are named: everything from the
 * `?` or `#` to the word's end goes, but for the closing marks it ends with. Linear in the word.
 */
function withoutLinkQuery(word: string): string {
  for (let at = word.indexOf('//'); at !== -1; at = word.indexOf('//', at + 2)) {
    if (at > 0 && !LINK_OPENERS.has(word[at - 1] ?? '')) continue
    const found = word.slice(at + 2).search(/[?#]/)
    if (found === -1) return word
    const query = at + 2 + found
    let end = word.length
    while (end > query + 1 && LINK_CLOSERS.has(word[end - 1] ?? '')) end--
    return word.slice(0, query) + word.slice(end)
  }
  return word
}

/**
 * Text as the queue keeps and shows it: links without their query strings and fragments (signed
 * URLs carry tokens there), made safe by {@link credentialFreeText}, then cut at
 * {@link RESPONSE_BODY_LIMIT}: cut first, a credential's name could be left without its value.
 */
export function redactedText(text: string, limit = RESPONSE_BODY_LIMIT): string {
  return credentialFreeText(text.replace(/\S+/g, (word) => withoutLinkQuery(word))).slice(0, limit)
}

/** Which fields of an answer are kept: a plain value, a text made safe, or an object's fields. */
export type Shape = 'value' | 'text' | { readonly [field: string]: Shape }

export const AUTHOR: Shape = { __typename: 'value', login: 'value' }
export const COMMENT: Shape = {
  databaseId: 'value',
  author: AUTHOR,
  body: 'text',
  createdAt: 'value'
}
const PULL_REQUEST: Shape = {
  id: 'value',
  number: 'value',
  title: 'text',
  url: 'value',
  isDraft: 'value',
  createdAt: 'value',
  repository: { id: 'value', nameWithOwner: 'value' },
  reviewDecision: 'value',
  mergeable: 'value',
  commits: {
    nodes: {
      commit: {
        oid: 'value',
        committedDate: 'value',
        statusCheckRollup: {
          state: 'value',
          contexts: {
            totalCount: 'value',
            nodes: {
              __typename: 'value',
              databaseId: 'value',
              name: 'text',
              conclusion: 'value',
              id: 'value',
              context: 'text',
              state: 'value',
              createdAt: 'value'
            }
          }
        }
      }
    }
  },
  latestOpinionatedReviews: {
    totalCount: 'value',
    nodes: { databaseId: 'value', state: 'value', author: AUTHOR }
  },
  comments: { totalCount: 'value', nodes: COMMENT },
  reviews: {
    totalCount: 'value',
    nodes: {
      databaseId: 'value',
      state: 'value',
      author: AUTHOR,
      body: 'text',
      submittedAt: 'value'
    }
  },
  reviewThreads: {
    totalCount: 'value',
    nodes: { comments: { totalCount: 'value', nodes: COMMENT } }
  }
}
const PAGE: Shape = {
  data: {
    viewer: { login: 'value' },
    search: {
      issueCount: 'value',
      pageInfo: { hasNextPage: 'value', endCursor: 'value' },
      nodes: PULL_REQUEST
    }
  }
}

/**
 * Only the fields `shape` names, texts made safe; lists keep their items' shape. A plain value
 * holding anything credential-shaped is dropped, not rewritten: a name, login or link made safe
 * could name another repository or person, and an author without a login is no one's.
 */
export function kept(value: unknown, shape: Shape): unknown {
  if (Array.isArray(value)) return value.map((each) => kept(each, shape))
  if (shape === 'text') return typeof value === 'string' ? redactedText(value) : null
  if (shape === 'value')
    return typeof value === 'string'
      ? credentialFreeText(value) === value
        ? value
        : null
      : ['number', 'boolean'].includes(typeof value)
        ? value
        : null
  if (!isPlainObject(value)) return null
  return Object.fromEntries(
    Object.entries(shape).flatMap(([field, each]) =>
      field in value ? [[field, kept(value[field], each)]] : []
    )
  )
}

/**
 * A `gh api graphql` answer as it is kept and read: only the fields the query asks for, its texts
 * made safe; null when it isn't JSON. Nothing else of gh's output is kept or passed on.
 */
export function keptPage(json: string): string | null {
  try {
    return JSON.stringify(kept(withoutUnsafeRepositories(JSON.parse(json)), PAGE))
  } catch {
    return null
  }
}

/** Whether a search node is a pull request of a repository named like a credential. */
function unsafeNode(node: unknown): boolean {
  const repository = isPlainObject(node) ? node['repository'] : null
  const name = isPlainObject(repository) ? repository['nameWithOwner'] : null
  return typeof name === 'string' && !safeRepository(name)
}

/**
 * The page with each pull request of a repository named like a credential left empty: it is never
 * kept, shown or sent, and the queue reads as incomplete.
 */
function withoutUnsafeRepositories(page: unknown): unknown {
  const data = isPlainObject(page) ? page['data'] : null
  const search = isPlainObject(data) ? data['search'] : null
  if (!isPlainObject(page) || !isPlainObject(data) || !isPlainObject(search)) return page
  const nodes: unknown = search['nodes']
  if (!Array.isArray(nodes)) return page
  return {
    ...page,
    data: {
      ...data,
      search: { ...search, nodes: nodes.map((node: unknown) => (unsafeNode(node) ? {} : node)) }
    }
  }
}

/** The first page's or a later one's contents, or null when it isn't a search answer. */
export function attentionPage(
  json: string
): { viewer: string; total: number; next: string | null; nodes: unknown[] } | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  if (!isPlainObject(data) || !isPlainObject(data['viewer']) || !isPlainObject(data['search']))
    return null
  const login = data['viewer']['login']
  const { issueCount, pageInfo, nodes } = data['search']
  if (
    typeof login !== 'string' ||
    typeof issueCount !== 'number' ||
    !isPlainObject(pageInfo) ||
    !Array.isArray(nodes)
  )
    return null
  const cursor = pageInfo['endCursor']
  const next = pageInfo['hasNextPage'] === true && typeof cursor === 'string' ? cursor : null
  const items: unknown[] = nodes
  return { viewer: login, total: issueCount, next, nodes: items }
}

const text = (value: unknown): value is string => typeof value === 'string'
const id = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value)

/** A connection's nodes and whether it has more than those. */
export function connection(
  value: unknown
): { nodes: unknown[]; total: number; more: boolean } | null {
  if (!isPlainObject(value) || !Array.isArray(value['nodes'])) return null
  const nodes: unknown[] = value['nodes']
  const total = typeof value['totalCount'] === 'number' ? value['totalCount'] : nodes.length
  return { nodes, total, more: total > nodes.length }
}

/** Who wrote it: a deleted account (null author) is GitHub's "ghost", a person. */
export function actorOf(author: unknown, viewer: string): AttentionActor | null {
  if (author === null) return { login: 'ghost', kind: 'human' }
  if (!isPlainObject(author) || !text(author['login'])) return null
  const login = author['login']
  if (login === viewer) return { login, kind: 'self' }
  const bot = author['__typename'] === 'Bot' || login.endsWith('[bot]')
  return { login, kind: bot ? 'bot' : 'human' }
}

const VERDICTS: Record<string, AttentionResponse['verdict']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  COMMENTED: null
}

/** A comment, review or inline comment node; `'skip'` for reviews that say nothing (pending, dismissed, empty). */
function responseOf(
  value: unknown,
  source: AttentionResponse['source'],
  viewer: string
): AttentionResponse | 'skip' | null {
  if (!isPlainObject(value) || !id(value['databaseId']) || !text(value['body'])) return null
  const actor = actorOf(value['author'], viewer)
  if (actor === null) return null
  const body = redactedText(value['body'])
  if (source !== 'review') {
    const at = value['createdAt']
    if (!text(at)) return null
    return { id: `${source}:${value['databaseId']}`, actor, at, body, source, verdict: null }
  }
  const state = value['state']
  if (!text(state)) return null
  const verdict = VERDICTS[state]
  const at = value['submittedAt']
  // A pending review is the viewer's unsent draft; a dismissed one no longer counts.
  if (verdict === undefined || !text(at)) return 'skip'
  // A review that only comments, without text, holds inline comments, which are read on their own.
  if (verdict === null && body.trim() === '') return 'skip'
  return { id: `review:${value['databaseId']}`, actor, at, body, source, verdict }
}

/** All responses of a connection, or null when one is malformed. */
export function responsesOf(
  nodes: unknown[],
  source: AttentionResponse['source'],
  viewer: string
): AttentionResponse[] | null {
  const responses: AttentionResponse[] = []
  for (const node of nodes) {
    const response = responseOf(node, source, viewer)
    if (response === null) return null
    if (response !== 'skip') responses.push(response)
  }
  return responses
}

/** The head commit's checks and the ids of its failing ones. */
function checksOf(rollup: unknown, head: string): (AttentionChecks & { ids: string[] }) | null {
  if (rollup === null)
    return { state: 'none', failing: [], total: 0, partial: false, verdict: 'none', ids: [] }
  if (!isPlainObject(rollup) || !text(rollup['state'])) return null
  const rawContexts = rollup['contexts']
  const contexts = connection(rawContexts)
  if (contexts === null) return null
  const failing: string[] = []
  const ids: string[] = []
  const states: CheckState[] = []
  for (const node of contexts.nodes) {
    if (!isPlainObject(node)) return null
    if (node['__typename'] === 'CheckRun') {
      if (!id(node['databaseId']) || !text(node['name'])) return null
      const conclusion = node['conclusion']
      // The read asks no status: a run without a conclusion hasn't finished.
      const state = runState(conclusion, conclusion !== null && conclusion !== undefined)
      states.push(state)
      if (state === 'failed') {
        failing.push(node['name'])
        ids.push(`run:${node['databaseId']}`)
      }
    } else if (node['__typename'] === 'StatusContext') {
      if (!text(node['id']) || !text(node['context']) || !text(node['state'])) return null
      const state = statusState(node['state'])
      states.push(state)
      if (state === 'failed') {
        failing.push(node['context'])
        ids.push(`status:${node['id']}:${String(node['createdAt'])}`)
      }
    } else states.push('unknown')
  }
  const state = ROLLUP_STATES[rollup['state']]
  if (state === undefined) return null
  // Missing, null or mismatched totalCount never proves every check was read.
  const complete = isPlainObject(rawContexts) && rawContexts['totalCount'] === contexts.nodes.length
  const verdict = checksVerdict(rollup['state'], states, complete, {
    allowSkippedWithCancelled: true
  })
  // Failing checks past those read still mark the commit, so a new push that fails comes back.
  if (state === 'failing' && verdict !== 'cancelled' && ids.length === 0) ids.push(`head:${head}`)
  return { state, failing, total: contexts.total, partial: contexts.more, verdict, ids }
}

const latest = (responses: AttentionResponse[]): AttentionResponse | null =>
  responses.at(-1) ?? null

/**
 * One search node as a queue item, or null when it doesn't have the expected shape. Its
 * link must be the pull request's own page on the account's host.
 */
function pullRequestItem(node: unknown, account: GitHubAccount): PullRequestItem | null {
  if (!isPlainObject(node)) return null
  const { number, title, url, isDraft, createdAt, repository, reviewDecision, mergeable } = node
  const name = isPlainObject(repository) ? repository['nameWithOwner'] : null
  if (
    !id(number) ||
    number < 1 ||
    !text(title) ||
    !text(createdAt) ||
    typeof isDraft !== 'boolean' ||
    !safeRepository(name) ||
    url !== `https://${account.host}/${name}/pull/${number}`
  )
    return null
  const commit = connection(node['commits'])?.nodes[0]
  const head = isPlainObject(commit) ? commit['commit'] : null
  if (!isPlainObject(head) || !text(head['oid']) || !text(head['committedDate'])) return null
  const checks = checksOf(head['statusCheckRollup'], head['oid'])
  const opinions = connection(node['latestOpinionatedReviews'])
  const comments = connection(node['comments'])
  const reviews = connection(node['reviews'])
  const threads = connection(node['reviewThreads'])
  if (checks === null || opinions === null || comments === null || reviews === null || !threads)
    return null

  const threadComments = threads.nodes.map((thread) =>
    isPlainObject(thread) ? connection(thread['comments']) : null
  )
  const parts = [
    responsesOf(comments.nodes, 'comment', account.login),
    responsesOf(reviews.nodes, 'review', account.login),
    ...threadComments.map((each) =>
      each === null ? null : responsesOf(each.nodes, 'inline', account.login)
    )
  ]
  if (parts.some((part) => part === null)) return null
  const all = parts
    .flatMap((part) => part ?? [])
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))

  const changeRequests: string[] = []
  const changesRequestedBy: string[] = []
  const approvedBy: string[] = []
  for (const review of opinions.nodes) {
    if (!isPlainObject(review) || !text(review['state'])) return null
    const actor = actorOf(review['author'], account.login)
    if (actor === null || actor.kind === 'self') continue
    if (review['state'] === 'CHANGES_REQUESTED') {
      const reviewId = review['databaseId']
      changeRequests.push(id(reviewId) ? `review:${reviewId}` : `reviewer:${actor.login}`)
      changesRequestedBy.push(actor.login)
    } else if (review['state'] === 'APPROVED' && actor.kind === 'human')
      approvedBy.push(actor.login)
  }
  // GitHub's decision counts every reviewer, also those past the ones read: it is the request then.
  const unnamedRequest = reviewDecision === 'CHANGES_REQUESTED' && changeRequests.length === 0
  if (unnamedRequest) changeRequests.push('decision:changes-requested')

  // The viewer's own comments and pushes are what other people's responses are new against.
  const own = all.filter((each) => each.actor.kind === 'self').map((each) => each.at)
  const lastOwn = [head['committedDate'], ...own].toSorted().at(-1) ?? head['committedDate']
  // An approval asks nothing of the author, nor does a request for changes its reviewer has since
  // approved; a bot's report isn't someone waiting for an answer.
  const external = latest(
    all.filter(
      (each) =>
        each.actor.kind === 'human' &&
        each.verdict !== 'approved' &&
        !(each.verdict === 'changes-requested' && approvedBy.includes(each.actor.login))
    )
  )
  const newReply = external !== null && external.at > lastOwn ? external : null
  const conflicting = mergeable === 'CONFLICTING'
  const approved =
    reviewDecision === 'APPROVED' || (reviewDecision === null && approvedBy.length > 0)

  const checksFailing = checks.state === 'failing' && checks.verdict !== 'cancelled'

  const reason: AttentionReason =
    changeRequests.length > 0
      ? 'changes-requested'
      : newReply !== null
        ? 'new-reply'
        : checksFailing
          ? 'checks-failing'
          : conflicting
            ? 'conflicts'
            : isDraft
              ? 'draft'
              : checks.state === 'running'
                ? 'checks-running'
                : approved
                  ? 'approved'
                  : 'awaiting-review'

  const people = all.filter((each) => each.actor.kind !== 'bot')
  const activityAt =
    [createdAt, head['committedDate'], ...people.map((each) => each.at)].toSorted().at(-1) ??
    createdAt
  const requested = all.filter((each) => changeRequests.includes(each.id))
  const quote =
    reason === 'changes-requested'
      ? (newReply ?? latest(requested))
      : reason === 'new-reply'
        ? newReply
        : latest(people)
  const responses = all.slice(-RESPONSES_KEPT)
  const { ids: failingChecks, ...shownChecks } = checks
  return {
    key: `${account.host}/${name}#${number}`,
    // A page kept before ids were read has none: the item stays shown, nothing is matched by name.
    id: safeNodeId(node['id']) ? node['id'] : null,
    repositoryId:
      isPlainObject(repository) && safeNodeId(repository['id']) ? repository['id'] : null,
    kind: 'pull-request',
    host: account.host,
    repository: name,
    number,
    title: redactedText(title),
    url,
    draft: isDraft,
    reason,
    quote,
    responses,
    responsesPartial:
      comments.more ||
      reviews.more ||
      threads.more ||
      threadComments.some((each) => each?.more === true) ||
      all.length > responses.length,
    checks: shownChecks,
    mergeable: conflicting ? 'conflicting' : mergeable === 'MERGEABLE' ? 'clean' : 'unknown',
    approvedBy,
    changesRequestedBy,
    reviewsPartial: opinions.more || unnamedRequest,
    activityAt,
    marks: {
      responseAt: external?.at ?? null,
      changeRequests,
      failingChecks: checksFailing ? failingChecks : [],
      conflicting
    }
  }
}

/**
 * The queue items in `gh api graphql` pages for {@link ATTENTION_QUERY}, in queue order, and how
 * many pull requests GitHub counted. Null when any page is malformed or was read for another login
 * than the account's: nothing of it is shown then.
 */
export function attentionItems(
  pages: readonly string[],
  account: GitHubAccount
): { items: PullRequestItem[]; total: number } | null {
  const items = new Map<string, PullRequestItem>()
  let total = 0
  for (const json of pages) {
    const page = attentionPage(json)
    if (page === null || page.viewer !== account.login) return null
    total = Math.max(total, page.total)
    for (const node of page.nodes) {
      // The search can hold results this query has no fields for, which come back empty.
      if (isPlainObject(node) && Object.keys(node).length === 0) continue
      const item = pullRequestItem(node, account)
      if (item === null) return null
      items.set(item.key, item)
    }
  }
  return { items: [...items.values()].toSorted(compareAttention), total }
}
