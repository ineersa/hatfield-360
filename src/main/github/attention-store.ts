import { app } from 'electron'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { snoozeUntil } from '../../shared/github-attention'
import {
  type AttentionItem,
  type AttentionMarks,
  type AttentionProblem,
  type AttentionSource,
  type AttentionView,
  type AuthoredIssue,
  type AuthoredResult,
  type GitHubAccount,
  type IssueDetailsResult,
  type PullRequestItem,
  type TrackingResult,
  type TriageAction,
  type TriageResult,
  type VisibilityResult
} from '../../shared/github-attention-api'
import { mapWithConcurrency } from '../../shared/limited-concurrency'
import { isPlainObject } from '../../shared/plain-object'
import { projectRepositories } from '../../shared/project-repositories'
import { writeFileAtomic } from '../files/atomic-write'
import { findGh, originOnGitHub, runGh, SIGNED_OUT_EXIT } from '../git/review'
import { featureBoundary, featureRun, ofThisRun } from '../settings/feature-context'
import { worktreeStore } from '../git/worktree-store'
import { PROJECTS_UNAVAILABLE } from '../tasks/task-project-store'
import { taskProjectFields, taskProjectsMigrated } from '../tasks/task-projects'
import { taskWorkflowSource } from '../tasks/task-workflow'
import {
  answeredLogin,
  AUTHORED_QUERY,
  authoredPage,
  authoredSearch,
  type AuthoredSession,
  continuable,
  continuedListing,
  listingView
} from './authored-issues'
import {
  type AccountState,
  accountKey,
  FILE_NAME,
  fileContents,
  GitHubStateUnavailable,
  loaded,
  marksOf,
  refused,
  STATE_UNAVAILABLE,
  stateFor
} from './attention-file'
import {
  changedRules,
  NO_RULES,
  type VisibilityFile,
  visibilityAccountKey,
  visibilityChangeOf,
  visibilityOf
} from './attention-visibility'
import { changeVisibilityFile, readVisibility } from './attention-visibility-store'
import { credentialFreeText, safeRepository } from './github-text'
import { ISSUE_DETAILS_QUERY, issueDetails } from './incoming-issues'
import {
  classification,
  incomingComplete,
  incomingView,
  ownedKnown,
  problemOf,
  problemText,
  refreshIncoming,
  withoutRepository
} from './incoming-sources'
import {
  changedSince,
  changedTracking,
  isStopped,
  NO_TRACKING,
  type Tracking,
  trackableName,
  trackedRepositories,
  trackingChanged,
  trackingTicket
} from './repository-tracking'
import {
  ATTENTION_MAX_PAGES,
  ATTENTION_QUERY,
  ATTENTION_SEARCH,
  attentionItems,
  confirmedGh,
  attentionPage,
  keptPage,
  knownHost,
  knownLogin,
  signedInAccounts
} from './pull-request-attention'

let accounts: Map<string, AccountState> | null = null
/**
 * Each account's tracking as saved, apart from what is read for it: a read never carries an old
 * copy back. A change is set here only once written.
 */
const trackings = new Map<string, Tracking>()
/** Repositories being stopped, by account: read as stopped already, saved as before until written. */
const stopping = new Map<string, Set<string>>()
let loading: Promise<Map<string, AccountState>> | null = null
/** Why each account's latest pull request read failed; not kept across restarts (issues keep theirs). */
const problems = new Map<string, AttentionProblem>()
/**
 * Created by me's latest listing per account: in memory only, never saved or put in a brief. Gone
 * when Created by me closes, GitHub is turned off, or gh no longer confirms the account.
 */
const authored = new Map<string, AuthoredSession>()
/** The latest listing request per account: an answer to an earlier one is dropped. */
const authoredLatest = new Map<string, number>()
let authoredRequests = 0
/** The refresh running for each account, which another one joins instead of reading again. */
const refreshing = new Map<string, Promise<void>>()
let writing: Promise<void> = Promise.resolve()

const file = (): string => join(app.getPath('userData'), FILE_NAME)

/** The account's tracking as reads take it: as saved, with a stop under way already in effect. */
function trackingFor(account: GitHubAccount): Tracking {
  const saved = trackings.get(accountKey(account)) ?? NO_TRACKING
  const pending = stopping.get(accountKey(account))
  if (pending === undefined || pending.size === 0) return saved
  const named = [...pending]
  return {
    tracked: saved.tracked.filter((each) => !pending.has(each.toLowerCase())),
    stopped: [...saved.stopped, ...named.filter((each) => !isStopped(saved, each))]
  }
}

function load(): Promise<Map<string, AccountState>> {
  if (accounts) return Promise.resolve(accounts)
  loading ??= readFile(file(), 'utf8')
    .catch((error: unknown) => {
      // Only a file that isn't there holds no choices; one that can't be read may hold them.
      if (isPlainObject(error) && error['code'] === 'ENOENT') return null
      throw new GitHubStateUnavailable()
    })
    .then((text) => {
      const read = loaded(text)
      for (const [key, each] of read.tracking) trackings.set(key, each)
      accounts = read.states
      return read.states
    })
    .catch((error: unknown) => {
      // Tried again at the next call.
      loading = null
      throw error
    })
  return loading
}

/**
 * Writes every account's state and tracking as they are when its turn comes, never as they were
 * asked: a write queued before a repository was stopped doesn't bring it back. Writes run one after
 * another, so the newest lands last. A `staged` tracking change is written with it and set only once
 * written, so no other write, and no read, takes it before it lasts.
 */
function save(staged?: {
  key: string
  tracking: Tracking
  /** Whether the change may still be made once its write's turn comes (the account confirmed). */
  still: () => Promise<boolean>
}): Promise<void> {
  writing = writing
    .catch(() => undefined)
    .then(async () => {
      // Its pins become Tasks projects first, once, from the file as it was: until they have,
      // nothing here is written over it.
      await taskProjectsMigrated()
      if (staged !== undefined) {
        // Queued behind other writes: GitHub turned off (and on again), or the account gone since,
        // and the change asked for then isn't made.
        featureBoundary()
        if (!(await staged.still())) throw new GitHubStateUnavailable()
        featureBoundary()
      }
      const states = accounts
      // A change is never taken as made without being written.
      if (states === null) {
        if (staged !== undefined) throw new GitHubStateUnavailable()
        return
      }
      const saved =
        staged === undefined ? trackings : new Map(trackings).set(staged.key, staged.tracking)
      // Titles and comments of private repositories: readable by the user only, written whole.
      await writeFileAtomic(file(), fileContents(states, saved), { mode: 0o600 })
      if (staged !== undefined) trackings.set(staged.key, staged.tracking)
    })
  return writing
}

/** A request's account, when it names one on a host this app reads. */
export function requestAccount(request: unknown): GitHubAccount | null {
  const account = isPlainObject(request) ? request['account'] : null
  if (!isPlainObject(account)) return null
  const { host, login } = account
  return typeof host === 'string' &&
    knownHost(host) &&
    typeof login === 'string' &&
    knownLogin(login)
    ? { host, login }
    : null
}

/** An item of the account's queue as last read, pull request or issue. */
const listedItem = (state: AccountState, key: string): AttentionItem | undefined => {
  const { pullRequests, incoming } = itemsOf(state)
  return [...(pullRequests?.items ?? []), ...incoming.items].find((each) => each.key === key)
}

/** The own issue Launch agent was last opened for: its identity alone, until GitHub is turned off. */
let offeredOwn: { account: string; key: string; repository: string; number: number } | null = null

/**
 * Launch agent opened for an item. Its launch leaves Created by me, which forgets the listing before
 * the terminal asks for it, so an own open issue listed now is held for that launch.
 */
export function offerItem(account: GitHubAccount, key: string): void {
  const own = authoredItem(account, key)
  if (own?.state !== 'open') return
  offeredOwn = { account: accountKey(account), key, repository: own.repository, number: own.number }
}

export function forgetOfferedItem(): void {
  offeredOwn = null
}

/**
 * A pull request or open issue an agent can be launched for, for an account gh must confirm now:
 * listed in its queue, or the own issue Launch agent was opened for. An issue the latest read
 * didn't see may be closed, so it isn't one.
 */
export async function launchableItem(
  account: GitHubAccount,
  key: string
): Promise<{ kind: AttentionItem['kind']; repository: string; number: number } | null> {
  if ((await confirmedGh(account)) === null) return null
  const state = (await load().catch(() => null))?.get(accountKey(account))
  const listed = state === undefined ? undefined : listedItem(state, key)
  if (listed !== undefined && (listed.kind === 'pull-request' || listed.confirmed)) return listed
  return offeredOwn?.key === key && offeredOwn.account === accountKey(account)
    ? { kind: 'issue', repository: offeredOwn.repository, number: offeredOwn.number }
    : null
}

/** `host/owner/repo` of every workspace repository whose origin is on GitHub. */
async function workspaceRepositories(): Promise<string[]> {
  const folders = worktreeStore
    .view()
    .flatMap((project) => projectRepositories(project))
    .filter((repository) => repository.status === 'git')
    .map((repository) => repository.folder)
  const remotes = await mapWithConcurrency(folders, 4, originOnGitHub)
  // A name shaped like a credential is never passed on.
  const names = remotes.flatMap((remote) =>
    remote === null || !safeRepository(`${remote.owner}/${remote.repo}`)
      ? []
      : [`${remote.host}/${remote.owner}/${remote.repo}`]
  )
  return [...new Set(names)]
}

/** The account's pull requests and incoming issues as last read. */
function itemsOf(state: AccountState): {
  pullRequests: { items: PullRequestItem[]; total: number } | null
  incoming: ReturnType<typeof incomingView>
} {
  const { account } = state
  return {
    pullRequests: attentionItems(state.pages, account),
    incoming: incomingView(account, state.incoming, trackingFor(account))
  }
}

function sourceOf(
  account: GitHubAccount,
  state: AccountState,
  visibility: VisibilityFile | null
): AttentionSource {
  const { pullRequests, incoming } = itemsOf(state)
  return {
    account,
    syncedAt: pullRequests === null ? null : state.syncedAt,
    problem: problems.get(accountKey(account)) ?? null,
    total: pullRequests?.total ?? 0,
    items: [...(pullRequests?.items ?? []), ...incoming.items],
    triage: state.triage,
    incoming: incoming.overview,
    visibility: visibilityOf(visibility, account)
  }
}

const UNKNOWN_ANSWER = 'GitHub answered for another account, or in a form this app does not know.'

/**
 * With both the pull requests and the incoming issues read in full, triage of items that left the
 * queue (merged, closed, converted to a task) is done with.
 */
function pruneTriage(state: AccountState): void {
  const { pullRequests, incoming } = itemsOf(state)
  if (pullRequests === null || pullRequests.items.length < pullRequests.total) return
  if (problems.has(accountKey(state.account))) return
  if (!incomingComplete(state.incoming, state.account)) return
  const keys = new Set([...pullRequests.items, ...incoming.items].map((item) => item.key))
  state.triage = Object.fromEntries(Object.entries(state.triage).filter(([key]) => keys.has(key)))
}

/**
 * The workflow fields the workspace's projects name in their own `.hatfield/settings.yaml`, by
 * `owner/repo` in lower case, for repositories on `host`: every distinct one, so settings naming
 * different fields are never settled by which was read last. A folder whose own settings name no
 * task workflow says nothing, whatever the user's settings name.
 */
async function workspaceWorkflowFields(host: string): Promise<Map<string, string[]>> {
  const folders = worktreeStore.view().flatMap((project) => {
    const repositories = projectRepositories(project).map((repository) => repository.folder)
    return repositories.length > 0 ? repositories : [project.folder]
  })
  // The folder's own settings only: the user's never stand in for a folder that names none.
  const sources = await mapWithConcurrency(folders, 4, (folder) =>
    taskWorkflowSource(folder, '').catch(() => null)
  )
  const fields = new Map<string, string[]>()
  for (const source of sources) {
    if (source === null || source.host !== host) continue
    const name = `${source.owner}/${source.repo}`
    if (!safeRepository(name) || credentialFreeText(source.field) !== source.field) continue
    const key = name.toLowerCase()
    const named = fields.get(key) ?? []
    if (!named.includes(source.field)) fields.set(key, [...named, source.field])
  }
  return fields
}

/**
 * How each repository of the account's tasks are told from its issues: by its workspace project's
 * settings, else by its project added to Tasks for this account, read on this machine only (never
 * a Tasks read of GitHub). Unreadable Tasks projects leave every other repository's field unknown.
 */
async function workflowFieldsFor(
  account: GitHubAccount
): Promise<(repository: string) => ReturnType<typeof classification>> {
  const [workspace, projects] = await Promise.all([
    workspaceWorkflowFields(account.host),
    taskProjectFields(account).catch(() => null)
  ])
  return (repository) => classification(repository, workspace, projects)
}

/** How often an issues read starts over for tracking changed while it ran, before it settles for what it read. */
const TRACKING_RETRIES = 3

/**
 * Reads the account's incoming issues and keeps them; a failure keeps what was read before.
 * Nothing it read of a repository whose tracking changed meanwhile is kept (stopped, or stopped and
 * restored, it shows unread), and it reads again for them.
 */
async function refreshIssues(gh: string, account: GitHubAccount): Promise<void> {
  const [states, classify] = await Promise.all([load(), workflowFieldsFor(account)])
  featureBoundary()
  for (let attempt = 0; attempt < TRACKING_RETRIES; attempt++) {
    const ticket = trackingTicket(account)
    const before = stateFor(states, account)
    const read = await refreshIncoming(
      gh,
      homedir(),
      account,
      before.incoming,
      trackingFor(account),
      classify,
      new Date().toISOString(),
      // GitHub isn't asked about a repository once stopped, or changed, after this read began.
      (repository) => !changedSince(account, repository, ticket)
    )
    // Turned off meanwhile, GitHub keeps what it had.
    featureBoundary()
    // Tracking may have changed while it read: the state is taken again.
    const state = stateFor(states, account)
    if ('failed' in read) {
      // Kept with what was read before, so it still says so after a restart.
      states.set(accountKey(account), {
        ...state,
        incoming: { ...state.incoming, problem: read.failed }
      })
      return
    }
    const tracking = trackingFor(account)
    const explicit = new Set(tracking.tracked.map((name) => name.toLowerCase()))
    const changed = (key: string): boolean => changedSince(account, key, ticket)
    const repositories = Object.fromEntries(
      Object.entries(read.repositories).filter(
        ([key, each]) =>
          !changed(key) &&
          !isStopped(tracking, each.repository) &&
          ((each.owned && each.excluded === null) || explicit.has(key))
      )
    )
    // A repository changed meanwhile keeps what is kept of it now: nothing, once stopped.
    for (const [key, each] of Object.entries(state.incoming.repositories))
      if (changed(key) && !isStopped(tracking, each.repository)) repositories[key] = each
    states.set(accountKey(account), {
      ...state,
      incoming: { ...read, repositories }
    })
    if (trackingTicket(account) === ticket) return
  }
}

/** Reads the account's pull requests, at most {@link ATTENTION_MAX_PAGES} pages, and keeps them. */
async function refreshPullRequests(gh: string, account: GitHubAccount): Promise<void> {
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
    featureBoundary()
    if (run.exitCode !== 0 || run.timedOut) {
      problems.set(accountKey(account), problemOf(run))
      return
    }
    const page = keptPage(run.stdout)
    if (page === null) {
      problems.set(accountKey(account), {
        kind: 'failed',
        message: UNKNOWN_ANSWER
      })
      return
    }
    pages.push(page)
    after = attentionPage(page)?.next ?? null
  } while (after !== null && pages.length < ATTENTION_MAX_PAGES)
  const read = attentionItems(pages, account)
  if (read === null) {
    problems.set(accountKey(account), {
      kind: 'failed',
      message: UNKNOWN_ANSWER
    })
    return
  }
  const states = await load()
  featureBoundary()
  problems.delete(accountKey(account))
  states.set(accountKey(account), {
    ...stateFor(states, account),
    syncedAt: new Date().toISOString(),
    pages
  })
}

/** Reads the account's pull requests, then its incoming issues: each keeps its own failure. */
async function refreshAccount(gh: string, account: GitHubAccount): Promise<void> {
  await refreshPullRequests(gh, account)
  await refreshIssues(gh, account)
  const states = await load()
  featureBoundary()
  const state = states.get(accountKey(account))
  if (state === undefined) return
  pruneTriage(state)
  await save()
}

/**
 * The signed-in accounts with what was read for them last time; asks GitHub only who is signed in.
 * A refresh under way is waited for, so this never answers with less than it will have read.
 */
export async function readAttention(): Promise<AttentionView> {
  // Only this run's refreshes: one begun before GitHub was turned off is never waited on.
  await Promise.allSettled(ofThisRun(refreshing))
  const gh = await findGh(homedir())
  if (gh === null) {
    forgetAuthoredIssues()
    return { status: 'no-gh' }
  }
  const signedIn = await signedInAccounts(gh)
  if ('failed' in signedIn) {
    forgetAuthoredIssues()
    return { status: 'failed', message: signedIn.failed }
  }
  // An account gh no longer confirms takes its own issues with it, a first listing under way too.
  for (const key of new Set([...authored.keys(), ...authoredLatest.keys()]))
    if (!signedIn.some((account) => accountKey(account) === key)) forgetAuthored(key)
  if (signedIn.length === 0) return { status: 'signed-out' }
  const [states, repositories, visibility] = await Promise.all([
    load().catch(() => null),
    workspaceRepositories(),
    readVisibility()
  ])
  // Without the saved choices nothing shows: what was stopped could show again.
  if (states === null) return { status: 'failed', message: STATE_UNAVAILABLE }
  return {
    status: 'ready',
    // Only accounts gh reports now: a cached queue never shows for another login.
    sources: signedIn.map((account) => sourceOf(account, stateFor(states, account), visibility)),
    workspaceRepositories: repositories
  }
}

/** Reads every signed-in account's queue from GitHub; a refresh already running is joined. */
export async function refreshAttention(): Promise<AttentionView> {
  const gh = await findGh(homedir())
  const signedIn = gh === null ? [] : await signedInAccounts(gh)
  // Without the saved choices nothing is read: what was stopped could be read again.
  const choices = await load().then(
    () => true,
    () => false
  )
  if (gh !== null && Array.isArray(signedIn) && choices)
    await Promise.all(
      signedIn.map((account) => {
        // Only a refresh of this same GitHub run is joined: not one begun before GitHub was turned off.
        const key = `${featureRun()} ${accountKey(account)}`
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
  if ((await confirmedGh(account)) === null) return { status: 'unavailable' }
  // Nothing is set aside, even in memory, that the save after it would be refused.
  const migrated = await taskProjectsMigrated().then(
    () => true,
    () => false
  )
  featureBoundary()
  if (!migrated) return { status: 'unavailable' }
  const states = await load().catch(() => null)
  featureBoundary()
  const state = states?.get(accountKey(account))
  const item = state === undefined ? undefined : listedItem(state, key)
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
  await save()
  return { status: 'done', triage }
}

const VISIBILITY_UNREADABLE =
  'The saved list of ignored items and hidden repositories can’t be read, so nothing was changed. It is github-attention-visibility.json in the app’s data folder.'

/**
 * Ignores an item or hides a repository from the account's Attention, or brings one back; on this
 * machine only. The account must be the one gh confirms now. An item or repository is left out
 * only as main read it now, under the name and id the window was shown; a rule comes back by its
 * id, whether or not it is still read.
 */
export async function changeVisibility(request: unknown): Promise<VisibilityResult> {
  const account = requestAccount(request)
  const change = visibilityChangeOf(request)
  if (account === null || change === null) throw new Error('Invalid visibility request.')
  featureBoundary()
  // Confirmed once its turn comes: a change queued behind another acts only for whom gh confirms then.
  return changeVisibilityFile<VisibilityResult>(async (saved) => {
    featureBoundary()
    if ((await confirmedGh(account)) === null)
      return { write: null, answer: { status: 'unavailable' } }
    featureBoundary()
    if (saved === null)
      return { write: null, answer: { status: 'invalid', message: VISIBILITY_UNREADABLE } }
    // Without the saved choices nothing is changed: what was stopped could be listed again.
    const states = await load().catch(() => null)
    featureBoundary()
    if (states === null)
      return { write: null, answer: { status: 'invalid', message: STATE_UNAVAILABLE } }
    const { pullRequests, incoming } = itemsOf(stateFor(states, account))
    const listing = {
      items: [...(pullRequests?.items ?? []), ...incoming.items],
      incoming: incoming.overview
    }
    const key = visibilityAccountKey(account)
    const changed = changedRules(saved.get(key) ?? NO_RULES, change, account, listing)
    if (changed.status !== 'done') return { write: null, answer: changed }
    const write = new Map(saved)
    write.set(key, changed.rules)
    return {
      write,
      answer: { status: 'done', visibility: { status: 'ready', ...changed.rules } }
    }
  })
}

/** Said for a name this app doesn't track: never one shaped like a credential, or with a dot segment. */
const TRACK_NAME = 'Name the repository as owner/repo.'

/** Tracking changes, one after another: each is checked against what the one before left. */
let changing: Promise<unknown> = Promise.resolve()

/**
 * Tracks a typed repository for the account, stops tracking one it reads now, or restores one
 * stopped; on this machine only, and never a Tasks project. Changes run one after another, each
 * checked when its turn comes against the account gh confirms then and what is tracked then.
 */
export async function changeTracking(request: unknown): Promise<TrackingResult> {
  const account = requestAccount(request)
  const change = isPlainObject(request) ? request['change'] : null
  if (
    account === null ||
    !isPlainObject(request) ||
    (change !== 'track' && change !== 'stop' && change !== 'restore')
  )
    throw new Error('Invalid tracking request.')
  const { repository } = request
  if (!trackableName(repository)) return refused(TRACK_NAME)
  const run = changing.then(() => changedNow(account, repository, change))
  changing = run.catch(() => undefined)
  return run
}

/**
 * One tracking change in its turn. Whatever was read of the repository is forgotten first, and a
 * read under way keeps nothing of it, so neither a restore nor a failure brings an earlier read
 * back. A stop is in effect for reads from then on; the change is set only once written, so
 * nothing changes when it can't be saved, and no write or read takes it before.
 */
async function changedNow(
  account: GitHubAccount,
  repository: string,
  change: 'track' | 'stop' | 'restore'
): Promise<TrackingResult> {
  if ((await confirmedGh(account)) === null) return { status: 'unavailable' }
  featureBoundary()
  // Pins become Tasks projects once, before anything retires them.
  const migrated = await taskProjectsMigrated().then(
    () => true,
    () => false
  )
  featureBoundary()
  if (!migrated) return refused(PROJECTS_UNAVAILABLE)
  const states = await load().catch(() => null)
  featureBoundary()
  if (states === null) return refused(STATE_UNAVAILABLE)
  const key = accountKey(account)
  const next = changedTracking(
    trackingFor(account),
    ownedKnown(stateFor(states, account).incoming),
    repository,
    change
  )
  if ('refused' in next) return refused(next.refused)
  const name = repository.toLowerCase()
  const pending = stopping.get(key) ?? new Set<string>()
  if (change === 'stop') stopping.set(key, pending.add(name))
  try {
    const state = stateFor(states, account)
    states.set(key, { ...state, incoming: withoutRepository(state.incoming, repository) })
    await trackingChanged(account, repository)
    featureBoundary()
    await save({
      key,
      tracking: next,
      still: async () => (await confirmedGh(account)) !== null
    })
  } catch {
    return refused('Tracking couldn’t be saved on this machine, so nothing changed.')
  } finally {
    pending.delete(name)
    if (pending.size === 0 && stopping.get(key) === pending) stopping.delete(key)
  }
  return { status: 'done' }
}

/** The repositories whose default branches an account's Repositories view reads, and `gh`. */
export type HealthTargets =
  | { status: 'no-gh' }
  | { status: 'signed-out' }
  | { status: 'failed'; message: string }
  | {
      status: 'ready'
      gh: string
      accounts: { account: GitHubAccount; repositories: string[] }[]
    }

/**
 * For each account gh confirms now, the repositories it tracks besides its own, then those it owns
 * (most recently updated first), each once, none it stopped: archived ones have no default branch
 * to judge. The one list health, security and releases read. Asks GitHub only who is signed in;
 * what discovery last found is reused.
 */
export async function healthTargets(): Promise<HealthTargets> {
  // Only this run's refreshes: one begun before GitHub was turned off is never waited on.
  await Promise.allSettled(ofThisRun(refreshing))
  const gh = await findGh(homedir())
  if (gh === null) return { status: 'no-gh' }
  const signedIn = await signedInAccounts(gh)
  if ('failed' in signedIn) return { status: 'failed', message: signedIn.failed }
  if (signedIn.length === 0) return { status: 'signed-out' }
  const states = await load().catch(() => null)
  // Without the saved choices nothing is read: what was stopped could be read again.
  if (states === null) return { status: 'failed', message: STATE_UNAVAILABLE }
  return {
    status: 'ready',
    gh,
    accounts: signedIn.map((account) => ({
      account,
      repositories: targetsOf(stateFor(states, account), trackingFor(account))
    }))
  }
}

/**
 * The repositories the account reads now for health, security and releases, from what is kept
 * (asking gh nothing); null when the saved choices can't be read. For a read ending: it keeps
 * nothing of a repository not among them.
 */
export async function healthTargetsNow(account: GitHubAccount): Promise<string[] | null> {
  const states = await load().catch(() => null)
  return states === null ? null : targetsOf(stateFor(states, account), trackingFor(account))
}

/** {@link healthTargets} of one account, from its state and tracking. */
function targetsOf(state: AccountState, tracking: Tracking): string[] {
  const archived = new Set([
    ...state.incoming.owned
      .filter((each) => each.archived)
      .map((each) => each.repository.toLowerCase()),
    ...Object.entries(state.incoming.repositories)
      .filter(([, each]) => each.excluded === 'archived')
      .map(([key]) => key)
  ])
  const tracked = trackedRepositories(ownedKnown(state.incoming), tracking)
  const names = [
    ...tracked.filter((each) => each.reason === 'tracked'),
    ...tracked.filter((each) => each.reason === 'owned')
  ].map((each) => each.repository)
  return names.filter((name) => safeRepository(name) && !archived.has(name.toLowerCase()))
}

function forgetAuthored(key: string): void {
  authored.delete(key)
  authoredLatest.delete(key)
}

/** Forgets every account's own issues; a listing under way is dropped when it answers. */
export function forgetAuthoredIssues(): void {
  authored.clear()
  authoredLatest.clear()
}

const authoredItem = (account: GitHubAccount, key: string): AuthoredIssue | undefined =>
  authored.get(accountKey(account))?.items.find((each) => each.key === key)

/**
 * Lists the issues the account opened, most recently updated first, a page at a time up to
 * the listing's limit: from the start, or continuing the account's latest listing (`more`). The
 * account must be the one gh confirms now and the one GitHub answers for, or its listing goes; an
 * answer overtaken by a later request, or arriving after Created by me closed or GitHub was turned
 * off, is dropped and changes nothing.
 */
export async function readAuthoredIssues(request: unknown): Promise<AuthoredResult> {
  const account = requestAccount(request)
  const state = isPlainObject(request) ? request['state'] : null
  const more = isPlainObject(request) ? request['more'] : undefined
  if (
    account === null ||
    (state !== 'open' && state !== 'closed') ||
    (more !== null && (typeof more !== 'number' || !Number.isSafeInteger(more)))
  )
    throw new Error('Invalid issues request.')
  const key = accountKey(account)
  const before = more === null ? null : (authored.get(key) ?? null)
  // A continuation of no current listing overtakes nothing: a listing under way still answers.
  if (
    more !== null &&
    (before === null || before.listing !== more || before.state !== state || !continuable(before))
  )
    return { status: 'stale' }
  const id = ++authoredRequests
  authoredLatest.set(key, id)
  const current = (): boolean => authoredLatest.get(key) === id
  const gh = await confirmedGh(account)
  featureBoundary()
  if (!current()) return { status: 'stale' }
  if (gh === null) {
    forgetAuthored(key)
    return { status: 'unavailable' }
  }
  // Tasks are told apart as in Incoming: never by whether this listing can read tracking.
  const classify = await workflowFieldsFor(account)
  featureBoundary()
  if (!current()) return { status: 'stale' }
  const run = await runGh(gh, homedir(), [
    'api',
    'graphql',
    '--hostname',
    account.host,
    '-f',
    `query=${AUTHORED_QUERY}`,
    '-f',
    `q=${authoredSearch(state)}`,
    ...(before?.next ? ['-f', `after=${before.next}`] : [])
  ])
  featureBoundary()
  // Overtaken, or the listing continued was dropped meanwhile (access lost on a details read):
  // a continuation never brings it back.
  if (!current() || (before !== null && authored.get(key) !== before)) return { status: 'stale' }
  // gh exits 1 when GitHub answers with errors beside its data (a result in an organization the
  // account can't read through this sign-in): what it did answer is read, the rest left out.
  const page =
    run.timedOut || run.stdout.trim() === ''
      ? null
      : authoredPage(run.stdout, account, state, classify)
  const answered = run.exitCode === 0 && !run.timedOut
  if (page === 'other-viewer' || run.exitCode === SIGNED_OUT_EXIT) {
    // GitHub answered for someone else, or gh was signed out: nothing read for this account stays.
    forgetAuthored(key)
    return { status: 'unavailable' }
  }
  if (page === null) {
    // A failed listing from the start leaves nothing (its rows were already gone); a failed
    // continuation keeps the pages read before, and Load more tries it again.
    if (more === null) authored.delete(key)
    return {
      status: 'failed',
      message: answered ? UNKNOWN_ANSWER : problemText(problemOf(run))
    }
  }
  const session: AuthoredSession = continuedListing(
    before,
    page,
    before?.listing ?? id,
    state,
    new Date().toISOString()
  )
  authored.set(key, session)
  return { status: 'read', listing: listingView(session) }
}

/**
 * One listed issue's whole body and latest comments, read for the account gh confirms now: an
 * incoming one, or one of the account's latest own listing, still listed when the answer arrives.
 */
export async function readIssueDetails(request: unknown): Promise<IssueDetailsResult> {
  const account = requestAccount(request)
  const key = isPlainObject(request) ? request['key'] : null
  if (account === null || typeof key !== 'string') throw new Error('Invalid issue request.')
  const own = authoredItem(account, key)
  // The listing it is one of: an answer arriving for an earlier listing of the same key is dropped.
  const listing = authored.get(accountKey(account))?.listing
  // Access lost for an own issue drops the listing it was one of, not a newer one under way.
  const lose = (): IssueDetailsResult => {
    if (own !== undefined && authored.get(accountKey(account))?.listing === listing)
      authored.delete(accountKey(account))
    return { status: 'unavailable' }
  }
  const gh = await confirmedGh(account)
  featureBoundary()
  if (gh === null) return lose()
  // An incoming issue as listed now; none while the saved choices can't be read (own ones still are).
  const incomingItem = async (): Promise<AttentionItem | undefined> => {
    const state = (await load().catch(() => null))?.get(accountKey(account))
    const found = state === undefined ? undefined : listedItem(state, key)
    return found?.kind === 'issue' ? found : undefined
  }
  const ticket = trackingTicket(account)
  const listed = await incomingItem()
  featureBoundary()
  const ownNow = (): boolean =>
    own !== undefined &&
    authored.get(accountKey(account))?.listing === listing &&
    authoredItem(account, key) !== undefined
  const item = listed ?? (ownNow() ? own : undefined)
  if (item === undefined) return { status: 'unavailable' }
  const [owner = '', name = ''] = item.repository.split('/')
  const run = await runGh(gh, homedir(), [
    'api',
    'graphql',
    '--hostname',
    account.host,
    '-f',
    `query=${ISSUE_DETAILS_QUERY}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    `number=${item.number}`
  ])
  featureBoundary()
  // Created by me closed or listed again meanwhile: the answer belongs to no listing shown.
  if (item === own && !ownNow()) return { status: 'unavailable' }
  if (item === own && run.exitCode === SIGNED_OUT_EXIT) return lose()
  if (run.exitCode !== 0 || run.timedOut) {
    const problem = problemOf(run)
    return {
      status: 'failed',
      message:
        problem.kind === 'failed'
          ? problem.message
          : problem.kind === 'offline'
            ? 'GitHub could not be reached.'
            : 'GitHub’s rate limit is used up.'
    }
  }
  // GitHub answered for someone else: the account's own listing goes with it.
  if (item === own && answeredLogin(run.stdout) !== account.login) return lose()
  // An incoming one stopped or restored while it read, or no longer listed: nothing of it is handed back.
  if (item !== own) {
    const still = await incomingItem()
    featureBoundary()
    if (changedSince(account, item.repository, ticket) || still?.key !== item.key)
      return { status: 'unavailable' }
  }
  const details = issueDetails(run.stdout, account)
  return details === null
    ? { status: 'failed', message: UNKNOWN_ANSWER }
    : { status: 'read', details }
}
