import { homedir } from 'node:os'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import type { TaskRepositorySuggestions, SuggestedRepositories } from '../../shared/task-board-api'
import { type GhRun, findGh, runGh } from '../git/review'
import { safeRepository } from '../github/github-text'
import { signedInAccounts } from '../github/pull-request-attention'
import { ghProblem, safeLogin } from './task-workflow'

/** Pages of 100 repositories read for an account at most: past these, the list says there are more. */
const SUGGESTION_PAGES = 3

/** Repositories that can hold tasks: the account's own, its organizations' and those it collaborates on. */
const SUGGESTIONS_QUERY = `query($after:String){viewer{login repositories(first:100,after:$after,affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],isArchived:false,hasIssuesEnabled:true,orderBy:{field:PUSHED_AT,direction:DESC}){pageInfo{hasNextPage endCursor}nodes{nameWithOwner}}}}`

type SuggestionPage = {
  viewer: string
  /** `owner/repo`, most recently pushed first. */
  names: string[]
  /** The cursor of the next page; null on the last. */
  next: string | null
  /** GitHub, or this app, left some of the page's repositories out. */
  partial: boolean
}

/**
 * A page of {@link SUGGESTIONS_QUERY}'s answer, also one GitHub gave with errors (an organization
 * wanting single sign-on); null when it isn't one. A name shaped like a credential is left out.
 */
export function parseSuggestionPage(json: string): SuggestionPage | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const list = isPlainObject(viewer) ? viewer['repositories'] : null
  if (!isPlainObject(value) || !isPlainObject(viewer) || !isPlainObject(list)) return null
  const { login } = viewer
  const { pageInfo, nodes } = list
  if (!safeLogin(login) || !isPlainObject(pageInfo) || !Array.isArray(nodes)) return null
  const { hasNextPage, endCursor } = pageInfo
  if (typeof hasNextPage !== 'boolean') return null
  if (hasNextPage && typeof endCursor !== 'string') return null
  const names = nodes.flatMap((node) =>
    isPlainObject(node) && safeRepository(node['nameWithOwner']) ? [node['nameWithOwner']] : []
  )
  return {
    viewer: login,
    names,
    next: hasNextPage && typeof endCursor === 'string' ? endCursor : null,
    partial: names.length < nodes.length || value['errors'] !== undefined
  }
}

/** Why a page wasn't read, in the app's words. */
function unread(run: GhRun, host: string): string {
  const found = ghProblem(run, host)
  return found.problem === 'signed-out' || found.problem === 'unavailable'
    ? found.message
    : `GitHub couldn’t list repositories on ${host}.`
}

async function suggestedFor(gh: string, account: GitHubAccount): Promise<SuggestedRepositories> {
  const { host, login } = account
  const ids = new Map<string, string>()
  let partial = false
  let after: string | null = null
  const listed = (coverage: Pick<SuggestedRepositories, 'more' | 'problem'>) => ({
    host,
    login,
    repositories: [...ids.values()],
    partial,
    ...coverage
  })
  for (let page = 0; page < SUGGESTION_PAGES; page++) {
    const run = await runGh(gh, homedir(), [
      'api',
      'graphql',
      '--hostname',
      host,
      ...(after === null ? [] : ['-f', `after=${after}`]),
      '-f',
      `query=${SUGGESTIONS_QUERY}`
    ])
    const read = run.timedOut ? null : parseSuggestionPage(run.stdout)
    if (read === null) return listed({ more: after !== null, problem: unread(run, host) })
    if (read.viewer !== login) {
      // Another account's names, and the first one's with them, aren't the confirmed account's.
      ids.clear()
      return listed({ more: false, problem: `The signed-in gh account on ${host} changed.` })
    }
    for (const name of read.names) {
      const id = host === 'github.com' ? name : `${host}/${name}`
      // A repository pushed to between pages can be on both.
      if (!ids.has(id.toLowerCase())) ids.set(id.toLowerCase(), id)
    }
    partial ||= read.partial
    if (read.next === null || read.next === after) return listed({ more: false, problem: null })
    after = read.next
  }
  return listed({ more: true, problem: null })
}

/**
 * The repositories Add project suggests, asked of GitHub read-only for each account gh confirms
 * signed in now. Nothing is kept here: the answer lasts as long as the dialog that asked.
 */
export async function suggestTaskRepositories(): Promise<TaskRepositorySuggestions> {
  const gh = await findGh(homedir())
  if (gh === null)
    return { status: 'problem', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' }
  const accounts = await signedInAccounts(gh)
  if (!Array.isArray(accounts))
    return { status: 'problem', message: 'gh couldn’t confirm the signed-in account.' }
  const signedIn = accounts.filter((account) => safeLogin(account.login))
  if (signedIn.length === 0)
    return { status: 'problem', message: 'gh isn’t signed in: run gh auth login.' }
  return {
    status: 'listed',
    accounts: await Promise.all(signedIn.map((account) => suggestedFor(gh, account)))
  }
}
