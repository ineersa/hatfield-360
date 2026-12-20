import { homedir } from 'node:os'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import type { TaskRepositorySuggestions, SuggestedRepositories } from '../../shared/task-board-api'
import { type GhRun, findGh, runGh } from '../git/review'
import { safeCursor, safeRepository } from '../github/github-text'
import { signedInAccounts } from '../github/pull-request-attention'
import { graphqlAnswer } from './graphql-answer'
import { ghProblem, safeLogin } from './task-workflow'

/** Pages read for an account at most: past these, the list says there are more. */
const SUGGESTION_PAGES = 3

/** Repositories that can hold tasks: the account's own, its organizations' and those it collaborates on. */
const SUGGESTIONS_QUERY = `query($after:String){viewer{login repositories(first:100,after:$after,affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],isArchived:false,hasIssuesEnabled:true,orderBy:{field:PUSHED_AT,direction:DESC}){pageInfo{hasNextPage endCursor}nodes{nameWithOwner}}}}`

/** The most repositories one page holds, as asked for. */
const SUGGESTION_PAGE = 100

/** An account's repositories as listed so far. */
export type Listing = {
  /** By the name in lower case: one pushed to between pages can be on both. */
  names: ReadonlyMap<string, string>
  /** GitHub, or this app, left some of the repositories read out. */
  partial: boolean
  /** The cursors followed: none is followed twice. */
  followed: readonly string[]
  /** Where to read on; null once the listing is over. */
  next: string | null
  /** There are repositories after those listed. */
  more: boolean
  /** Why listing stopped before its end. */
  problem: string | null
}

export const NO_LISTING: Listing = {
  names: new Map(),
  partial: false,
  followed: [],
  next: null,
  more: false,
  problem: null
}

const over = (listing: Listing, rest: Partial<Listing>): Listing => ({
  ...listing,
  next: null,
  ...rest
})

/**
 * The listing with the page `run` answered, for `account`. Names stay only while that account is
 * the one answering: another one's answer, a lost sign-in or an answer not to be trusted drops all
 * of them, and only a passing failure (timeout, rate limit, network) keeps those read before. A
 * page that doesn't lead on to a new one ends the listing as incomplete, never as whole.
 */
export function withPage(listing: Listing, run: GhRun, account: GitHubAccount): Listing {
  const { host, login } = account
  const answer = graphqlAnswer(run)
  const viewer = answer?.data['viewer']
  const list = isPlainObject(viewer) ? viewer['repositories'] : null
  const pageInfo = isPlainObject(list) ? list['pageInfo'] : null
  const nodes = isPlainObject(list) ? list['nodes'] : null
  if (answer === null) {
    const found = ghProblem({ ...run, stdout: '' }, host)
    if (found.problem === 'unavailable')
      return over(listing, { more: listing.followed.length > 0, problem: found.message })
    return over(NO_LISTING, {
      problem: found.problem === 'signed-out' ? found.message : notListed(host)
    })
  }
  if (isPlainObject(viewer) && safeLogin(viewer['login']) && viewer['login'] !== login)
    return over(NO_LISTING, { problem: accountChanged(host) })
  if (
    !isPlainObject(viewer) ||
    viewer['login'] !== login ||
    !isPlainObject(pageInfo) ||
    typeof pageInfo['hasNextPage'] !== 'boolean' ||
    !Array.isArray(nodes) ||
    nodes.length > SUGGESTION_PAGE ||
    // Only a part of the list itself may be missing.
    answer.errors.some(({ path }) => path[0] !== 'viewer' || path[1] !== 'repositories')
  )
    return over(NO_LISTING, { problem: notListed(host) })
  const read = nodes.flatMap((node) =>
    isPlainObject(node) && safeRepository(node['nameWithOwner']) ? [node['nameWithOwner']] : []
  )
  const names = new Map(listing.names)
  for (const name of read)
    if (!names.has(name.toLowerCase()))
      names.set(name.toLowerCase(), host === 'github.com' ? name : `${host}/${name}`)
  const { hasNextPage, endCursor } = pageInfo
  const page: Listing = {
    ...listing,
    names,
    partial: listing.partial || read.length < nodes.length || answer.errors.length > 0
  }
  // A page GitHub said holds more, yet brought nothing new, isn't its list's end.
  const advanced = names.size > listing.names.size || read.length < nodes.length
  const continued = listing.followed.length > 0
  const brokeOff = { more: true, problem: `GitHub’s list of ${host} broke off.` }
  if (!hasNextPage) return over(page, continued && !advanced ? brokeOff : {})
  if (!safeCursor(endCursor) || listing.followed.includes(endCursor) || !advanced)
    return over(page, brokeOff)
  if (listing.followed.length + 1 >= SUGGESTION_PAGES) return over(page, { more: true })
  return { ...page, next: endCursor, followed: [...listing.followed, endCursor] }
}

const notListed = (host: string): string => `GitHub couldn’t list repositories on ${host}.`

const accountChanged = (host: string): string => `The signed-in gh account on ${host} changed.`

async function suggestedFor(gh: string, account: GitHubAccount): Promise<SuggestedRepositories> {
  let listing = NO_LISTING
  do {
    const run = await runGh(gh, homedir(), [
      'api',
      'graphql',
      '--hostname',
      account.host,
      ...(listing.next === null ? [] : ['-f', `after=${listing.next}`]),
      '-f',
      `query=${SUGGESTIONS_QUERY}`
    ])
    listing = withPage(listing, run, account)
  } while (listing.next !== null)
  const { names, more, partial, problem } = listing
  return { ...account, repositories: [...names.values()], more, partial, problem }
}

/** The lists of the accounts gh confirms once all were read; another's names go, with why. */
export const stillSignedIn = (
  lists: readonly SuggestedRepositories[],
  now: readonly GitHubAccount[]
): SuggestedRepositories[] =>
  lists.map((list) =>
    now.some((account) => account.host === list.host && account.login === list.login)
      ? list
      : {
          host: list.host,
          login: list.login,
          repositories: [],
          more: false,
          partial: false,
          problem: accountChanged(list.host)
        }
  )

/**
 * The repositories Add project suggests, asked of GitHub read-only for each account gh confirms
 * signed in, before the first is read and again once all were. Nothing is kept here: the answer lasts as long as the dialog that asked.
 */
export async function suggestTaskRepositories(): Promise<TaskRepositorySuggestions> {
  const gh = await findGh(homedir())
  if (gh === null)
    return { status: 'problem', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' }
  const unconfirmed = {
    status: 'problem',
    message: 'gh couldn’t confirm the signed-in account.'
  } as const
  const accounts = await signedInAccounts(gh)
  if (!Array.isArray(accounts)) return unconfirmed
  const signedIn = accounts.filter((account) => safeLogin(account.login))
  if (signedIn.length === 0)
    return { status: 'problem', message: 'gh isn’t signed in: run gh auth login.' }
  const lists = await Promise.all(signedIn.map((account) => suggestedFor(gh, account)))
  const now = await signedInAccounts(gh)
  return Array.isArray(now)
    ? { status: 'listed', accounts: stillSignedIn(lists, now) }
    : unconfirmed
}
