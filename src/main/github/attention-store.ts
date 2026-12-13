import { app } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { snoozeUntil } from '../../shared/github-attention'
import {
  type AttentionMarks,
  type AttentionProblem,
  type AttentionSource,
  type AttentionTriage,
  type AttentionView,
  type GitHubAccount,
  type TriageAction,
  type TriageResult
} from '../../shared/github-attention-api'
import { mapWithConcurrency } from '../../shared/limited-concurrency'
import { isPlainObject } from '../../shared/plain-object'
import { projectRepositories } from '../../shared/project-repositories'
import { writeFileAtomic } from '../files/atomic-write'
import { findGh, originOnGitHub, runGh, SIGNED_OUT_EXIT } from '../git/review'
import { worktreeStore } from '../git/worktree-store'
import {
  ATTENTION_MAX_PAGES,
  ATTENTION_QUERY,
  ATTENTION_SEARCH,
  attentionItems,
  attentionPage,
  confirmedAccounts,
  keptPage,
  knownHost
} from './pull-request-attention'

/**
 * `userData/github-attention.json`: per account (host and login), the search pages last read and
 * the items set aside. Private to the user; nothing in it goes back to GitHub.
 */
const FILE_NAME = 'github-attention.json'
const FILE_VERSION = 1

type AccountState = {
  account: GitHubAccount
  syncedAt: string | null
  /** The `gh api graphql` answers, kept as read so a cached queue is validated like a fresh one. */
  pages: string[]
  triage: Record<string, AttentionTriage>
}

const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

let accounts: Map<string, AccountState> | null = null
let loading: Promise<Map<string, AccountState>> | null = null
/** Why each account's latest refresh failed; not kept across restarts. */
const problems = new Map<string, AttentionProblem>()
/** The refresh running for each account, which another one joins instead of reading again. */
const refreshing = new Map<string, Promise<void>>()
let writing: Promise<void> = Promise.resolve()

const file = (): string => join(app.getPath('userData'), FILE_NAME)

const ids = (list: unknown): list is string[] =>
  Array.isArray(list) && list.every((each) => typeof each === 'string')

function marksOf(value: unknown): AttentionTriage['marks'] | null {
  if (!isPlainObject(value)) return null
  const { responseAt, changeRequests, failingChecks, conflicting } = value
  if (
    (responseAt !== null && typeof responseAt !== 'string') ||
    !ids(changeRequests) ||
    !ids(failingChecks) ||
    typeof conflicting !== 'boolean'
  )
    return null
  return { responseAt, changeRequests, failingChecks, conflicting }
}

function triageOf(value: unknown): AttentionTriage | null {
  if (!isPlainObject(value)) return null
  const { action, until } = value
  const marks = marksOf(value['marks'])
  if (marks === null) return null
  if (action === 'reviewed' && until === null) return { action, until, marks }
  if (action === 'snoozed' && typeof until === 'string' && !Number.isNaN(Date.parse(until)))
    return { action, until, marks }
  return null
}

/** One account's saved state; a damaged entry is dropped, a damaged triage entry too. */
function accountStateOf(value: unknown): AccountState | null {
  if (!isPlainObject(value)) return null
  const { host, login, syncedAt, pages, triage } = value
  if (
    typeof host !== 'string' ||
    !knownHost(host) ||
    typeof login !== 'string' ||
    (syncedAt !== null && typeof syncedAt !== 'string') ||
    !Array.isArray(pages) ||
    !pages.every((page) => typeof page === 'string') ||
    !isPlainObject(triage)
  )
    return null
  const entries = Object.entries(triage).flatMap(([key, entry]) => {
    const parsed = triageOf(entry)
    return parsed === null ? [] : [[key, parsed] as const]
  })
  // Pages kept by an earlier version are cut down to what this one keeps, and made safe again.
  const kept = pages.map(keptPage)
  const safe = kept.every((page) => page !== null) ? kept.filter((page) => page !== null) : null
  return {
    account: { host, login },
    syncedAt: safe === null ? null : syncedAt,
    pages: safe ?? [],
    triage: Object.fromEntries(entries)
  }
}

function load(): Promise<Map<string, AccountState>> {
  if (accounts) return Promise.resolve(accounts)
  loading ??= readFile(file(), 'utf8')
    .then((text) => {
      const data: unknown = JSON.parse(text)
      const saved = isPlainObject(data) && Array.isArray(data['accounts']) ? data['accounts'] : []
      const states = saved.map(accountStateOf).filter((state) => state !== null)
      return new Map(states.map((state) => [accountKey(state.account), state]))
    })
    .catch(() => new Map<string, AccountState>())
    .then((loaded) => (accounts = loaded))
  return loading
}

/** Writes every account's state; writes run one after another, so the newest lands last. */
function save(states: Map<string, AccountState>): Promise<void> {
  const saved = [...states.values()].map(({ account, ...state }) => ({ ...account, ...state }))
  const contents = `${JSON.stringify({ version: FILE_VERSION, accounts: saved })}\n`
  writing = writing
    .catch(() => undefined)
    .then(async () => {
      // Titles and comments of private repositories: readable by the user only, from the first
      // write on (an atomic write keeps the mode of the file it replaces).
      await mkdir(app.getPath('userData'), { recursive: true })
      await writeFile(file(), '', { flag: 'wx', mode: 0o600 }).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      })
      await writeFileAtomic(file(), contents)
    })
  return writing
}

/**
 * The accounts `gh` is signed in to as active, on hosts this app reads, that GitHub confirmed just
 * now (see {@link confirmedAccounts}).
 */
async function signedInAccounts(gh: string): Promise<GitHubAccount[] | { failed: string }> {
  const run = await runGh(gh, homedir(), ['auth', 'status', '--json', 'hosts'])
  if (run.exitCode !== 0 && run.exitCode !== 1)
    // gh's own output is never passed on: it can hold anything gh knows.
    return { failed: `gh auth status exited with ${run.exitCode ?? 'no code'}.` }
  return confirmedAccounts(run.stdout)
}

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

/** `host/owner/repo` of every workspace repository whose origin is on GitHub. */
async function workspaceRepositories(): Promise<string[]> {
  const folders = worktreeStore
    .view()
    .flatMap((project) => projectRepositories(project))
    .filter((repository) => repository.status === 'git')
    .map((repository) => repository.folder)
  const remotes = await mapWithConcurrency(folders, 4, originOnGitHub)
  const names = remotes.flatMap((remote) =>
    remote === null ? [] : [`${remote.host}/${remote.owner}/${remote.repo}`]
  )
  return [...new Set(names)]
}

function sourceOf(account: GitHubAccount, state: AccountState | undefined): AttentionSource {
  const read = state ? attentionItems(state.pages, account) : null
  return {
    account,
    syncedAt: read === null ? null : (state?.syncedAt ?? null),
    problem: problems.get(accountKey(account)) ?? null,
    total: read?.total ?? 0,
    items: read?.items ?? [],
    triage: state?.triage ?? {}
  }
}

const UNKNOWN_ANSWER = 'GitHub answered for another account, or in a form this app does not know.'

/** What `gh` couldn't do, in the app's words: its own output is only matched, never passed on. */
function problemOf(run: {
  timedOut: boolean
  exitCode: number | null
  stderr: string
}): AttentionProblem {
  const output = run.stderr.trim()
  if (run.timedOut) return { kind: 'offline' }
  if (/rate limit/i.test(output)) return { kind: 'rate-limited' }
  if (/error connecting|dial tcp|no such host|network is unreachable|timeout/i.test(output))
    return { kind: 'offline' }
  if (run.exitCode === SIGNED_OUT_EXIT) return { kind: 'failed', message: 'gh is signed out.' }
  return { kind: 'failed', message: `gh exited with ${run.exitCode ?? 'no code'}.` }
}

/** Reads the account's pull requests, at most {@link ATTENTION_MAX_PAGES} pages, and keeps them. */
async function refreshAccount(gh: string, account: GitHubAccount): Promise<void> {
  const pages: string[] = []
  let after: string | null = null
  do {
    const run = await runGh(gh, homedir(), [
      'api',
      'graphql',
      '--hostname',
      account.host,
      '-f',
      `query=${ATTENTION_QUERY}`,
      '-f',
      `q=${ATTENTION_SEARCH}`,
      ...(after === null ? [] : ['-f', `after=${after}`])
    ])
    if (run.exitCode !== 0 || run.timedOut) {
      problems.set(accountKey(account), problemOf(run))
      return
    }
    const page = keptPage(run.stdout)
    if (page === null) {
      problems.set(accountKey(account), { kind: 'failed', message: UNKNOWN_ANSWER })
      return
    }
    pages.push(page)
    after = attentionPage(page)?.next ?? null
  } while (after !== null && pages.length < ATTENTION_MAX_PAGES)
  const read = attentionItems(pages, account)
  if (read === null) {
    problems.set(accountKey(account), { kind: 'failed', message: UNKNOWN_ANSWER })
    return
  }
  problems.delete(accountKey(account))
  const states = await load()
  const triage = states.get(accountKey(account))?.triage ?? {}
  // With every open pull request read, triage of the ones that closed is done with.
  const complete = read.items.length >= read.total
  const keys = new Set(read.items.map((item) => item.key))
  states.set(accountKey(account), {
    account,
    syncedAt: new Date().toISOString(),
    pages,
    triage: complete
      ? Object.fromEntries(Object.entries(triage).filter(([key]) => keys.has(key)))
      : triage
  })
  await save(states)
}

/**
 * The signed-in accounts with what was read for them last time; asks GitHub only who is signed in.
 * A refresh under way is waited for, so this never answers with less than it will have read.
 */
export async function readAttention(): Promise<AttentionView> {
  await Promise.allSettled(refreshing.values())
  const gh = await findGh(homedir())
  if (gh === null) return { status: 'no-gh' }
  const signedIn = await signedInAccounts(gh)
  if ('failed' in signedIn) return { status: 'failed', message: signedIn.failed }
  if (signedIn.length === 0) return { status: 'signed-out' }
  const [states, repositories] = await Promise.all([load(), workspaceRepositories()])
  return {
    status: 'ready',
    // Only accounts gh reports now: a cached queue never shows for another login.
    sources: signedIn.map((account) => sourceOf(account, states.get(accountKey(account)))),
    workspaceRepositories: repositories
  }
}

/** Reads every signed-in account's queue from GitHub; a refresh already running is joined. */
export async function refreshAttention(): Promise<AttentionView> {
  const gh = await findGh(homedir())
  const signedIn = gh === null ? [] : await signedInAccounts(gh)
  if (gh !== null && Array.isArray(signedIn))
    await Promise.all(
      signedIn.map((account) => {
        const key = accountKey(account)
        const running =
          refreshing.get(key) ?? refreshAccount(gh, account).finally(() => refreshing.delete(key))
        refreshing.set(key, running)
        return running
      })
    )
  return readAttention()
}

const TRIAGE_ACTIONS: readonly TriageAction[] = [
  'reviewed',
  'snooze-tomorrow',
  'snooze-week',
  'clear'
]

const sameMarks = (a: AttentionMarks, b: AttentionMarks): boolean =>
  a.responseAt === b.responseAt &&
  a.conflicting === b.conflicting &&
  a.changeRequests.join('\n') === b.changeRequests.join('\n') &&
  a.failingChecks.join('\n') === b.failingChecks.join('\n')

/**
 * Sets an item aside, or brings it back. The account must be the one gh is signed in to now and
 * the item in what was read for it; Reviewed and Snooze keep the marks read, and only when they are
 * the ones the user was shown (`seen`), so news that arrived since isn't set aside unseen.
 */
export async function triageAttention(request: unknown): Promise<TriageResult> {
  if (!isPlainObject(request) || !isPlainObject(request['account']))
    throw new Error('Invalid triage request.')
  const { host, login } = request['account']
  const { key, action } = request
  const valid = TRIAGE_ACTIONS.find((each) => each === action)
  const seen = request['seen'] === null ? null : marksOf(request['seen'])
  if (
    typeof host !== 'string' ||
    typeof login !== 'string' ||
    typeof key !== 'string' ||
    !valid ||
    (valid !== 'clear' && seen === null)
  )
    throw new Error('Invalid triage request.')
  const account = { host, login }
  const gh = await findGh(homedir())
  const signedIn = gh === null ? [] : await signedInAccounts(gh)
  if (!Array.isArray(signedIn) || !signedIn.some((each) => sameAccount(each, account)))
    return { status: 'unavailable' }
  const states = await load()
  const state = states.get(accountKey(account))
  const item = state
    ? attentionItems(state.pages, state.account)?.items.find((each) => each.key === key)
    : undefined
  if (!state || !item) return { status: 'unavailable' }
  if (seen !== null && !sameMarks(seen, item.marks)) return { status: 'changed' }
  const triage = { ...state.triage }
  if (valid === 'clear') delete triage[key]
  else
    triage[key] =
      valid === 'reviewed'
        ? { action: 'reviewed', until: null, marks: item.marks }
        : {
            action: 'snoozed',
            until: snoozeUntil(valid === 'snooze-week' ? 'week' : 'tomorrow', new Date()),
            marks: item.marks
          }
  state.triage = triage
  await save(states)
  return { status: 'done', triage }
}
