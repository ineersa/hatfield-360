import type {
  AttentionTriage,
  GitHubAccount,
  TrackingResult
} from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { instant } from './authored-issues'
import { credentialFreeText, safeRepository } from './github-text'
import { type IncomingState, incomingStateOf, NO_INCOMING } from './incoming-sources'
import { NO_TRACKING, type Tracking, trackingOf } from './repository-tracking'
import { keptPage, knownHost, knownLogin, savedAccountOf } from './pull-request-attention'

/**
 * `userData/github-attention.json`: per account (host and login), the search pages last read, the
 * items set aside and its tracking. Private to the user; nothing in it goes back to GitHub.
 */
export const FILE_NAME = 'github-attention.json'
const FILE_VERSION = 1

export type AccountState = {
  account: GitHubAccount
  syncedAt: string | null
  /** The `gh api graphql` answers, kept as read so a cached queue is validated like a fresh one. */
  pages: string[]
  triage: Record<string, AttentionTriage>
  incoming: IncomingState
}

export const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

/** Names kept in marks (reviewers, checks): none holding anything shaped like a credential. */
const ids = (list: unknown): list is string[] =>
  Array.isArray(list) &&
  list.every((each) => typeof each === 'string' && credentialFreeText(each) === each)

/** A time as kept: only an instant as GitHub and this app write them, else none. */
const time = (value: unknown): value is string => instant(value) !== null

/** Marks as kept, or as sent: null when any part isn't one this app writes, and the entry goes. */
export function marksOf(value: unknown): AttentionTriage['marks'] | null {
  if (!isPlainObject(value)) return null
  const { responseAt, changeRequests, failingChecks, conflicting } = value
  if (
    (responseAt !== null && !time(responseAt)) ||
    !ids(changeRequests) ||
    !ids(failingChecks) ||
    typeof conflicting !== 'boolean'
  )
    return null
  return { responseAt, changeRequests, failingChecks, conflicting }
}

/** Whether `key` names an item of a repository on `host` that is kept: never one named like a credential. */
function itemKey(key: string, host: string): boolean {
  const name = /^([^#]+)#[1-9]\d*$/.exec(key)?.[1]
  return (
    name !== undefined && name.startsWith(`${host}/`) && safeRepository(name.slice(host.length + 1))
  )
}

function triageOf(value: unknown): AttentionTriage | null {
  if (!isPlainObject(value)) return null
  const { action, until } = value
  const marks = marksOf(value['marks'])
  if (marks === null) return null
  if (action === 'reviewed' && until === null) return { action, until, marks }
  if (action === 'snoozed' && time(until)) return { action, until, marks }
  return null
}

/** One account's saved state; a damaged entry is dropped, a damaged triage entry too. */
function accountStateOf(value: unknown): AccountState | null {
  const saved = savedAccountOf(value)
  if (saved === null || !isPlainObject(value)) return null
  const { host, login, syncedAt, pages, triage } = saved
  const { incoming } = value
  const entries = Object.entries(triage).flatMap(([key, entry]) => {
    const parsed = triageOf(entry)
    return parsed === null || !itemKey(key, host) ? [] : [[key, parsed] as const]
  })
  // Pages kept by an earlier version are cut down to what this one keeps, and made safe again.
  const kept = pages.map(keptPage)
  const safe = kept.every((page) => page !== null) ? kept.filter((page) => page !== null) : null
  return {
    account: { host, login },
    // A sync time not written as one says nothing was read.
    syncedAt: safe === null || !time(syncedAt) ? null : syncedAt,
    pages: safe ?? [],
    triage: Object.fromEntries(entries),
    incoming: incomingStateOf(incoming)
  }
}

export const stateFor = (states: Map<string, AccountState>, account: GitHubAccount): AccountState =>
  states.get(accountKey(account)) ?? {
    account,
    syncedAt: null,
    pages: [],
    triage: {},
    incoming: NO_INCOMING
  }

/** Said for every failure to read the saved choices: what failed is never quoted. */
export const STATE_UNAVAILABLE =
  'The GitHub view’s saved choices couldn’t be read; its file on this machine was left as it is.'

export class GitHubStateUnavailable extends Error {
  constructor() {
    super(STATE_UNAVAILABLE)
  }
}

export const refused = (message: string): TrackingResult => ({
  status: 'invalid',
  message
})

/**
 * The saved accounts, and each one's tracking, from the file's text: null when there is no file.
 * What was read for an account is a cache: a damaged part of it is dropped. Its tracking holds the
 * user's opt-outs: a file that is there but empty, cut short, isn't this version, names an account
 * twice, or holds tracking not as written, is refused whole, left as it is and never written over,
 * so nothing stopped is read again.
 */
export function loaded(text: string | null): {
  states: Map<string, AccountState>
  tracking: Map<string, Tracking>
} {
  const states = new Map<string, AccountState>()
  const tracking = new Map<string, Tracking>()
  if (text === null) return { states, tracking }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new GitHubStateUnavailable()
  }
  if (!isPlainObject(data) || data['version'] !== FILE_VERSION || !Array.isArray(data['accounts']))
    throw new GitHubStateUnavailable()
  for (const entry of data['accounts']) {
    if (!isPlainObject(entry)) throw new GitHubStateUnavailable()
    const { host, login } = entry
    const chosen = trackingOf(entry)
    if (
      typeof host !== 'string' ||
      !knownHost(host) ||
      typeof login !== 'string' ||
      !knownLogin(login)
    ) {
      // An entry for no account this app reads, holding no choice, is a cache to drop.
      if (chosen === null || chosen.tracked.length > 0 || chosen.stopped.length > 0)
        throw new GitHubStateUnavailable()
      continue
    }
    const account = { host, login }
    const key = accountKey(account)
    if (chosen === null || tracking.has(key)) throw new GitHubStateUnavailable()
    tracking.set(key, chosen)
    states.set(key, accountStateOf(entry) ?? stateFor(new Map(), account))
  }
  return { states, tracking }
}

/** The account a key names; null for none (keys are only made from accounts). */
function accountOfKey(key: string): GitHubAccount | null {
  const [host, login] = key.split(' ')
  return host === undefined || login === undefined ? null : { host, login }
}

/** The file's text for every account's state and tracking: no pins, only tracking. */
export function fileContents(
  states: ReadonlyMap<string, AccountState>,
  trackings: ReadonlyMap<string, Tracking>
): string {
  const keys = new Set([...states.keys(), ...trackings.keys()])
  const saved = [...keys].flatMap((key) => {
    const state = states.get(key)
    const tracking = trackings.get(key) ?? NO_TRACKING
    const account = state?.account ?? accountOfKey(key)
    if (account === null) return []
    const { account: _account, ...rest } = state ?? stateFor(new Map(), account)
    return [{ ...account, ...rest, ...tracking }]
  })
  return `${JSON.stringify({ version: FILE_VERSION, accounts: saved })}\n`
}
