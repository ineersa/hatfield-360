import type { AuthoredIssue, AuthoredState, GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { taskExcerpt } from '../tasks/task-board'
import { credentialFreeText, REPOSITORY_NAME, safeRepository } from './github-text'
import { ISSUE_VALUES, issueWorkflow, REPOSITORY_FIELDS } from './incoming-issues'
import { redactedText } from './pull-request-attention'

/** Issues read per page of Created by me. */
const AUTHORED_PAGE = 25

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

/**
 * One page of {@link AUTHORED_QUERY}'s answer for `account`: only issues the account opened, named
 * and made safe before anything is cut. Pull requests and repositories named like a credential are
 * left out, and not counted in `total`. Null when it isn't an answer, or is another login's.
 */
export function authoredPage(
  json: string,
  account: GitHubAccount,
  state: AuthoredState,
  /** The workflow fields named for `owner/repo`, as Incoming names them. */
  fieldsFor: (repository: string) => readonly string[]
): { total: number; next: string | null; items: AuthoredIssue[] } | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const search = isPlainObject(data) ? data['search'] : null
  if (!isPlainObject(viewer) || viewer['login'] !== account.login || !isPlainObject(search))
    return null
  const { issueCount, pageInfo, nodes } = search
  if (!count(issueCount) || !isPlainObject(pageInfo) || !Array.isArray(nodes)) return null
  const items: AuthoredIssue[] = []
  let refused = 0
  for (const node of nodes) {
    // Null for an issue the account can't read here (an SSO-protected organization): left out.
    if (node === null) {
      refused++
      continue
    }
    if (!isPlainObject(node)) return null
    if (node['__typename'] !== 'Issue') {
      refused++
      continue
    }
    const { number, title, body, updatedAt, author, comments, repository } = node
    const name = isPlainObject(repository) ? repository['nameWithOwner'] : null
    const opener = isPlainObject(author) ? author['login'] : null
    if (text(name) && REPOSITORY_NAME.test(name) && !safeRepository(name)) {
      refused++
      continue
    }
    const total = isPlainObject(comments) ? comments['totalCount'] : null
    if (
      !count(number) ||
      number < 1 ||
      !text(title) ||
      !text(body) ||
      !text(updatedAt) ||
      Number.isNaN(Date.parse(updatedAt)) ||
      !count(total) ||
      !safeRepository(name) ||
      (node['state'] !== 'OPEN' && node['state'] !== 'CLOSED')
    )
      return null
    // The search names the author; one answered as someone else's is never shown as the user's.
    // Its index lags the issue: one closed or reopened since is left out of the other state's list.
    if (opener !== account.login || node['state'] !== (state === 'open' ? 'OPEN' : 'CLOSED')) {
      refused++
      continue
    }
    items.push({
      key: `${account.host}/${name}#${number}`,
      host: account.host,
      repository: name,
      number,
      title: credentialFreeText(title),
      url: `https://${account.host}/${name}/issues/${number}`,
      state: node['state'] === 'OPEN' ? 'open' : 'closed',
      updatedAt,
      // Signed links lose their query, then credentials go, before the excerpt cuts anything.
      excerpt: taskExcerpt(credentialFreeText(redactedText(body, BODY_LIMIT))),
      comments: total,
      workflow: issueWorkflow(repository, node['issueFieldValues'], fieldsFor(name))
    })
  }
  const cursor = pageInfo['endCursor']
  const next = pageInfo['hasNextPage'] === true && text(cursor) ? cursor : null
  return { total: Math.max(0, issueCount - refused), next, items }
}
