import { compareAttention } from '../../shared/github-attention'
import {
  RESPONSE_BODY_LIMIT,
  type AttentionActor,
  type AttentionChecks,
  type AttentionItem,
  type AttentionReason,
  type AttentionResponse,
  type GitHubAccount
} from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'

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
        number title url isDraft createdAt
        repository { nameWithOwner }
        reviewDecision mergeable
        commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state contexts(first: 50) { totalCount nodes {
          __typename
          ... on CheckRun { databaseId name conclusion }
          ... on StatusContext { id context state createdAt }
        } } } } } }
        latestOpinionatedReviews(first: 20) { nodes { databaseId state author { __typename login } } }
        comments(last: 10) { totalCount nodes { databaseId author { __typename login } body createdAt } }
        reviews(last: 10) { totalCount nodes { databaseId state author { __typename login } body submittedAt } }
        reviewThreads(last: 20) { totalCount nodes { comments(last: 3) { totalCount nodes { databaseId author { __typename login } body createdAt } } } }
      }
    }
  }
}`

/** Waiting items with nothing new for this long are Quiet. */
const QUIET_AFTER_MS = 14 * 24 * 60 * 60 * 1000

/** The newest responses an item keeps for its details. */
const RESPONSES_KEPT = 15

const NEEDS_YOU: readonly AttentionReason[] = [
  'changes-requested',
  'new-reply',
  'checks-failing',
  'conflicts'
]

const ROLLUP_STATES: Record<string, AttentionChecks['state']> = {
  SUCCESS: 'passing',
  FAILURE: 'failing',
  ERROR: 'failing',
  PENDING: 'running',
  EXPECTED: 'running'
}

const FAILED_RUNS = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'])
const FAILED_STATUSES = new Set(['FAILURE', 'ERROR'])

/**
 * Text as the queue keeps and shows it: cut at {@link RESPONSE_BODY_LIMIT}, without credentials in
 * links (`user:secret@`), links' query strings (signed URLs carry tokens there) or anything shaped
 * like a GitHub token.
 */
export function redactedText(text: string): string {
  return text
    .slice(0, RESPONSE_BODY_LIMIT)
    .replace(/\b([a-z][\w+.-]*:\/\/)[^\s/@]+@/gi, '$1')
    .replace(/\b([a-z][\w+.-]*:\/\/[^\s?#)>\]]+)[?#][^\s)>\]]*/gi, '$1')
    .replace(/\b(?:gh[opusr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[redacted]')
}

/** Every `body` and `title` in a parsed answer, redacted; the rest as it is. */
function redactedBodies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactedBodies)
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      (key === 'body' || key === 'title') && typeof each === 'string'
        ? redactedText(each)
        : redactedBodies(each)
    ])
  )
}

/** A `gh api graphql` answer as it is kept on disk: its texts redacted; null when it isn't JSON. */
export function keptPage(json: string): string | null {
  try {
    return JSON.stringify(redactedBodies(JSON.parse(json)))
  } catch {
    return null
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
function connection(value: unknown): { nodes: unknown[]; total: number; more: boolean } | null {
  if (!isPlainObject(value) || !Array.isArray(value['nodes'])) return null
  const nodes: unknown[] = value['nodes']
  const total = typeof value['totalCount'] === 'number' ? value['totalCount'] : nodes.length
  return { nodes, total, more: total > nodes.length }
}

/** Who wrote it: a deleted account (null author) is GitHub's "ghost", a person. */
function actorOf(author: unknown, viewer: string): AttentionActor | null {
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
function responsesOf(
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
  if (rollup === null) return { state: 'none', failing: [], total: 0, partial: false, ids: [] }
  if (!isPlainObject(rollup) || !text(rollup['state'])) return null
  const contexts = connection(rollup['contexts'])
  if (contexts === null) return null
  const failing: string[] = []
  const ids: string[] = []
  for (const node of contexts.nodes) {
    if (!isPlainObject(node)) return null
    if (node['__typename'] === 'CheckRun') {
      if (!id(node['databaseId']) || !text(node['name'])) return null
      if (text(node['conclusion']) && FAILED_RUNS.has(node['conclusion'])) {
        failing.push(node['name'])
        ids.push(`run:${node['databaseId']}`)
      }
    } else if (node['__typename'] === 'StatusContext') {
      if (!text(node['id']) || !text(node['context']) || !text(node['state'])) return null
      if (FAILED_STATUSES.has(node['state'])) {
        failing.push(node['context'])
        ids.push(`status:${node['id']}:${String(node['createdAt'])}`)
      }
    }
  }
  const state = ROLLUP_STATES[rollup['state']]
  if (state === undefined) return null
  // Failing checks past those read still mark the commit, so a new push that fails comes back.
  if (state === 'failing' && ids.length === 0) ids.push(`head:${head}`)
  return { state, failing, total: contexts.total, partial: contexts.more, ids }
}

const latest = (responses: AttentionResponse[]): AttentionResponse | null =>
  responses.at(-1) ?? null

/**
 * One search node as a queue item at `now`, or null when it doesn't have the expected shape. Its
 * link must be the pull request's own page on the account's host.
 */
function pullRequestItem(node: unknown, account: GitHubAccount, now: number): AttentionItem | null {
  if (!isPlainObject(node)) return null
  const { number, title, url, isDraft, createdAt, repository, reviewDecision, mergeable } = node
  const name = isPlainObject(repository) ? repository['nameWithOwner'] : null
  if (
    !id(number) ||
    number < 1 ||
    !text(title) ||
    !text(createdAt) ||
    typeof isDraft !== 'boolean' ||
    !text(name) ||
    !/^[\w.-]+\/[\w.-]+$/.test(name) ||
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
    if (review['state'] === 'CHANGES_REQUESTED' && id(review['databaseId'])) {
      changeRequests.push(`review:${review['databaseId']}`)
      changesRequestedBy.push(actor.login)
    } else if (review['state'] === 'APPROVED' && actor.kind === 'human')
      approvedBy.push(actor.login)
  }

  // The viewer's own comments and pushes are what other people's responses are new against.
  const own = all.filter((each) => each.actor.kind === 'self').map((each) => each.at)
  const lastOwn = [head['committedDate'], ...own].toSorted().at(-1) ?? head['committedDate']
  // An approval asks nothing of the author; a bot's report isn't someone waiting for an answer.
  const external = latest(
    all.filter((each) => each.actor.kind === 'human' && each.verdict !== 'approved')
  )
  const newReply = external !== null && external.at > lastOwn ? external : null
  const conflicting = mergeable === 'CONFLICTING'
  const approved =
    reviewDecision === 'APPROVED' || (reviewDecision === null && approvedBy.length > 0)

  const reason: AttentionReason =
    changeRequests.length > 0
      ? 'changes-requested'
      : newReply !== null
        ? 'new-reply'
        : checks.state === 'failing'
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
  const quiet = now - Date.parse(activityAt) >= QUIET_AFTER_MS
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
    kind: 'pull-request',
    host: account.host,
    repository: name,
    number,
    title: redactedText(title),
    url,
    draft: isDraft,
    group: NEEDS_YOU.includes(reason) ? 'needs-you' : quiet ? 'quiet' : 'waiting',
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
    activityAt,
    marks: {
      responseAt: external?.at ?? null,
      changeRequests,
      failingChecks: checks.state === 'failing' ? failingChecks : [],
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
  account: GitHubAccount,
  now: number
): { items: AttentionItem[]; total: number } | null {
  const items = new Map<string, AttentionItem>()
  let total = 0
  for (const json of pages) {
    const page = attentionPage(json)
    if (page === null || page.viewer !== account.login) return null
    total = Math.max(total, page.total)
    for (const node of page.nodes) {
      // The search can hold results this query has no fields for, which come back empty.
      if (isPlainObject(node) && Object.keys(node).length === 0) continue
      const item = pullRequestItem(node, account, now)
      if (item === null) return null
      items.set(item.key, item)
    }
  }
  return { items: [...items.values()].toSorted(compareAttention), total }
}
