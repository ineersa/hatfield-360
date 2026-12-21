import type {
  AttentionProblem,
  GitHubAccount,
  IncomingOverview,
  IncomingRepository,
  IssueItem,
  OwnedRepository
} from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { type GhRun, runGh, SIGNED_OUT_EXIT } from '../git/review'
import { instant } from './authored-issues'
import { credentialFreeText, safeNodeId, safeRepository } from './github-text'
import { isStopped, trackedRepositories, type Tracking } from './repository-tracking'
import {
  carriedOver,
  incomingIssues,
  ISSUE_BATCH,
  issuesAnswer,
  issuesQuery,
  NO_ISSUES,
  OWNED_MAX_PAGES,
  OWNED_QUERY,
  ownedPage,
  storedRepository
} from './incoming-issues'

/** What was last read of a tracked repository's issues. */
type RepositoryState = {
  /** `owner/repo`, as GitHub spells it. */
  repository: string
  owned: boolean
  /** When the first read that worked was: issues opened since are new. Until one, the time of the first try. */
  baselineAt: string
  readAt: string | null
  /** The repository as kept from the latest read that worked; null before one. */
  read: Record<string, unknown> | null
  /** Issues of earlier reads that the latest, stopping short, didn't reach. */
  carried: unknown[]
  /** The workflow field names it was read with. */
  fields: string[]
  /** Why its tasks can't be told from its issues (its workflow field isn't known for sure); null when they can. */
  fieldsProblem: string | null
  /** Why what is shown of it wasn't confirmed by the latest read; null when it was. */
  problem: string | null
  /** Archived, or with issues off: nothing of it is read or shown. */
  excluded: 'archived' | 'issues-off' | null
  /** GitHub's id for it, from the answer that excluded it: never carried from an earlier one. */
  id?: string
}

/** An account's incoming issues as kept: discovery's list and each tracked repository's read. */
export type IncomingState = {
  syncedAt: string | null
  /** Why the latest read failed as a whole; nothing shown is confirmed then. Kept across restarts. */
  problem: AttentionProblem | null
  owned: OwnedRepository[]
  ownedTotal: number
  /** By `owner/repo` in lower case: GitHub names ignore case. */
  repositories: Record<string, RepositoryState>
}

export const NO_INCOMING: IncomingState = {
  syncedAt: null,
  problem: null,
  owned: [],
  ownedTotal: 0,
  repositories: {}
}

const text = (value: unknown): value is string => typeof value === 'string'
const names = (value: unknown): value is string[] => Array.isArray(value) && value.every(text)
/** A time as kept: only an instant as GitHub and this app write them. */
const time = (value: unknown): value is string => instant(value) !== null

function ownedOf(value: unknown): OwnedRepository | null {
  if (!isPlainObject(value)) return null
  const { repository, id, fork, archived, issuesEnabled, openIssues } = value
  if (!safeRepository(repository)) return null
  if (typeof fork !== 'boolean' || typeof archived !== 'boolean') return null
  if (typeof issuesEnabled !== 'boolean' || typeof openIssues !== 'number') return null
  // Discovered before ids were kept: none is guessed.
  return { repository, id: safeNodeId(id) ? id : null, fork, archived, issuesEnabled, openIssues }
}

/** Carried issue nodes read back through the kept fields. */
function carriedNodes(carried: unknown[]): unknown[] {
  const issues = storedRepository({ issues: { nodes: carried } })?.['issues']
  const nodes = isPlainObject(issues) ? issues['nodes'] : null
  return Array.isArray(nodes) ? nodes : []
}

const EXCLUSIONS = ['archived', 'issues-off'] as const

const CONFLICTING = 'Workspace projects name different workflow fields for it.'
const PROJECTS_UNREADABLE =
  'Projects added to Tasks couldn’t be read, so its workflow field isn’t known.'
/** For a saved reason or field name that isn't one this app wrote: never read as ordinary. */
const FIELDS_UNKNOWN = 'Its workflow field isn’t known for sure.'
const FIELDS_PROBLEMS = [CONFLICTING, PROJECTS_UNREADABLE, FIELDS_UNKNOWN] as const

function repositoryStateOf(value: unknown): RepositoryState | null {
  if (!isPlainObject(value)) return null
  const { repository, owned, baselineAt, readAt, read, carried, fields, problem } = value
  if (!safeRepository(repository) || typeof owned !== 'boolean') return null
  // Times only as written: anything else is damage, and the entry goes.
  if (!time(baselineAt) || (readAt !== null && !time(readAt))) return null
  if (problem !== null && !text(problem)) return null
  if (!Array.isArray(carried) || !names(fields)) return null
  const excluded = EXCLUSIONS.find((each) => each === value['excluded']) ?? null
  // Only the app's own reasons are kept; a field name holding a credential is never reused.
  const saved = value['fieldsProblem']
  const fieldsProblem =
    fields.some((field) => credentialFreeText(field) !== field) ||
    (saved !== undefined && saved !== null && !FIELDS_PROBLEMS.some((each) => each === saved))
      ? FIELDS_UNKNOWN
      : (FIELDS_PROBLEMS.find((each) => each === saved) ?? null)
  // Read back through the kept fields again: nothing else of the file reaches the queue.
  const stored = read === null || excluded !== null ? null : storedRepository(read)
  const { id } = value
  return {
    ...(excluded !== null && safeNodeId(id) ? { id } : {}),
    repository,
    owned,
    baselineAt,
    readAt: stored === null && excluded === null ? null : readAt,
    read: stored,
    carried: excluded === null ? carriedNodes(carried) : [],
    fields: fieldsProblem === FIELDS_UNKNOWN ? [] : fields,
    // Saved before it was kept (absent): nothing then was told apart without a field.
    fieldsProblem,
    problem: problem === null ? null : credentialFreeText(problem),
    excluded
  }
}

export function problemValue(value: unknown): AttentionProblem | null {
  if (!isPlainObject(value)) return null
  const { kind, message } = value
  if (kind === 'rate-limited' || kind === 'offline') return { kind }
  return kind === 'failed' && text(message) ? { kind, message: credentialFreeText(message) } : null
}

/** Saved incoming state; a damaged part is dropped, the whole when it isn't one. */
export function incomingStateOf(value: unknown): IncomingState {
  if (!isPlainObject(value)) return NO_INCOMING
  const { syncedAt, owned, ownedTotal, repositories } = value
  if (!Array.isArray(owned)) return NO_INCOMING
  if (typeof ownedTotal !== 'number' || !isPlainObject(repositories)) return NO_INCOMING
  const kept = owned.map(ownedOf)
  return {
    // A sync time not written as one says it wasn't read: what was read of each repository stays.
    syncedAt: time(syncedAt) ? syncedAt : null,
    problem: problemValue(value['problem']),
    owned: kept.filter((each) => each !== null),
    // A repository dropped as damaged was still counted: discovery reads as incomplete.
    ownedTotal,
    repositories: Object.fromEntries(
      Object.entries(repositories).flatMap(([key, each]) => {
        const state = repositoryStateOf(each)
        return state !== null && state.repository.toLowerCase() === key ? [[key, state]] : []
      })
    )
  }
}

const UNKNOWN_ANSWER = 'GitHub answered for another account, or in a form this app does not know.'

/** What `gh` couldn't do, in the app's words: its own output is only matched, never passed on. */
export function problemOf(run: GhRun): AttentionProblem {
  const output = run.stderr.trim()
  if (run.timedOut) return { kind: 'offline' }
  if (/rate limit/i.test(output)) return { kind: 'rate-limited' }
  if (/error connecting|dial tcp|no such host|network is unreachable|timeout/i.test(output))
    return { kind: 'offline' }
  if (run.exitCode === SIGNED_OUT_EXIT) return { kind: 'failed', message: 'gh is signed out.' }
  return { kind: 'failed', message: `gh exited with ${run.exitCode ?? 'no code'}.` }
}

export const problemText = (problem: AttentionProblem): string =>
  problem.kind === 'rate-limited'
    ? 'GitHub’s rate limit is used up.'
    : problem.kind === 'offline'
      ? 'GitHub could not be reached.'
      : problem.message

/** A repository's baseline: kept from its first read that worked, else this one's. */
const baselineOf = (before: RepositoryState | undefined, now: string): string =>
  before?.read === null || before === undefined ? now : before.baselineAt

/** A tracked repository to read: `owned` as discovery found it, `fields` its workflow field names. */
type Tracked = { repository: string; owned: boolean } & Classification

/**
 * How a repository's tasks are told from its issues: the workflow field names to read it with, or
 * why that isn't known for sure, which makes every issue of it that may be a task uncertain.
 */
export type Classification = { fields: string[]; fieldsProblem: string | null }

/**
 * The repository's workflow field: the one its workspace projects' settings name, else the one it
 * was added to Tasks with for this account. Settings naming different fields, or Tasks' projects
 * unreadable (`projects` null), leave it unknown: never one picked over another.
 */
export function classification(
  repository: string,
  workspace: ReadonlyMap<string, readonly string[]>,
  projects: ReadonlyMap<string, string> | null
): Classification {
  const key = repository.toLowerCase()
  const named = workspace.get(key) ?? []
  if (named.length > 1) return { fields: [], fieldsProblem: CONFLICTING }
  if (named.length === 1) return { fields: [...named], fieldsProblem: null }
  if (projects === null) return { fields: [], fieldsProblem: PROJECTS_UNREADABLE }
  const field = projects.get(key)
  return { fields: field === undefined ? [] : [field], fieldsProblem: null }
}

const NOT_REACHED =
  'The latest read of your repositories stopped short of it: what is shown was read before.'
const INACCESSIBLE = 'The signed-in account can’t read it, or it was renamed, moved or deleted.'
const UNKNOWN_FORM = 'GitHub answered in a form this app does not know.'

/** A repository nothing is read of: archived, or with issues off, as the answer with `id` said. */
const excludedState = (
  entry: Tracked,
  before: RepositoryState | undefined,
  excluded: 'archived' | 'issues-off',
  now: string,
  id: string | null
): RepositoryState => ({
  ...(id === null ? {} : { id }),
  repository: entry.repository,
  owned: entry.owned,
  baselineAt: baselineOf(before, now),
  readAt: now,
  read: null,
  carried: [],
  fields: entry.fields,
  fieldsProblem: entry.fieldsProblem,
  problem: null,
  excluded
})

/**
 * What a refresh reads, from what discovery found (`owned`, of `total`), the tracking and what was
 * read before: repositories it settles without asking GitHub (archived or issues off; a confirmed
 * zero open issues; owned ones a discovery stopping short didn't reach, kept unconfirmed), and those
 * to read. A tracked one is read whatever discovery reached, unless discovery found it archived or
 * issues off. Nothing stopped is read or kept.
 */
export function incomingPlan(input: {
  owned: readonly OwnedRepository[]
  total: number
  previous: IncomingState
  tracking: Tracking
  classify: (repository: string) => Classification
  now: string
}): { repositories: Record<string, RepositoryState>; toRead: Tracked[] } {
  const { owned, previous, tracking, classify, now } = input
  const explicit = new Set(tracking.tracked.map((name) => name.toLowerCase()))
  const discovered = new Set(owned.map((each) => each.repository.toLowerCase()))
  const complete = owned.length >= input.total
  const repositories: Record<string, RepositoryState> = {}
  const toRead: Tracked[] = []
  const tracked = trackedRepositories(owned, tracking)
  for (const each of owned) {
    const key = each.repository.toLowerCase()
    if (isStopped(tracking, each.repository)) continue
    const entry = { repository: each.repository, owned: true, ...classify(each.repository) }
    const before = previous.repositories[key]
    if (each.archived || !each.issuesEnabled) {
      // Listed only while tracked besides, so that can be seen and stopped.
      if (explicit.has(key))
        repositories[key] = excludedState(
          entry,
          before,
          each.archived ? 'archived' : 'issues-off',
          now,
          each.id
        )
      continue
    }
    if (each.openIssues > 0) {
      toRead.push(entry)
      continue
    }
    // Discovery counted none open: closed and converted ones go, and the baseline starts now.
    repositories[key] = {
      repository: each.repository,
      owned: true,
      baselineAt: baselineOf(before, now),
      readAt: now,
      read: NO_ISSUES,
      carried: [],
      fields: entry.fields,
      fieldsProblem: entry.fieldsProblem,
      problem: null,
      excluded: null
    }
  }
  for (const { repository, reason } of tracked) {
    const key = repository.toLowerCase()
    if (reason !== 'tracked' || discovered.has(key)) continue
    const before = previous.repositories[key]
    toRead.push({
      repository,
      owned: !complete && before?.owned === true,
      ...classify(repository)
    })
  }
  // Owned repositories a discovery stopping short didn't reach keep what was read, unconfirmed.
  if (!complete)
    for (const [key, state] of Object.entries(previous.repositories))
      if (
        state.owned &&
        !discovered.has(key) &&
        !explicit.has(key) &&
        !isStopped(tracking, state.repository)
      )
        repositories[key] = { ...state, problem: NOT_REACHED }
  return { repositories, toRead }
}

/**
 * A tracked repository after its batch was read: `read` as kept, null when GitHub couldn't give
 * it; `failed` when the whole batch failed. What can't be confirmed keeps what was read before,
 * with why.
 */
export function repositoryRead(input: {
  account: GitHubAccount
  entry: Tracked
  before: RepositoryState | undefined
  read: Record<string, unknown> | null
  failed: string | null
  now: string
}): RepositoryState {
  const { account, entry, before, read, now } = input
  const key = entry.repository.toLowerCase()
  const kept = (problem: string): RepositoryState => ({
    repository: before?.repository ?? entry.repository,
    owned: entry.owned,
    baselineAt: before?.baselineAt ?? now,
    readAt: before?.readAt ?? null,
    read: before?.read ?? null,
    carried: before?.carried ?? [],
    fields: before?.fields ?? entry.fields,
    fieldsProblem: before?.fieldsProblem ?? entry.fieldsProblem,
    problem,
    excluded: before?.excluded ?? null
  })
  if (input.failed !== null) return kept(input.failed)
  const name = read?.['nameWithOwner']
  if (read === null || !safeRepository(name) || name.toLowerCase() !== key)
    return kept(INACCESSIBLE)
  const { isArchived, hasIssuesEnabled } = read
  if (typeof isArchived !== 'boolean' || typeof hasIssuesEnabled !== 'boolean')
    return kept(UNKNOWN_FORM)
  const named = { ...entry, repository: name }
  const id = safeNodeId(read['id']) ? read['id'] : null
  if (isArchived) return excludedState(named, before, 'archived', now, id)
  if (!hasIssuesEnabled) return excludedState(named, before, 'issues-off', now, id)
  const baselineAt = baselineOf(before, now)
  const issues = incomingIssues({
    account,
    repository: name,
    read,
    carried: [],
    fields: entry.fields,
    fieldsProblem: entry.fieldsProblem,
    baselineAt,
    confirmed: true
  })
  if (issues === null) return kept(UNKNOWN_FORM)
  return {
    repository: name,
    owned: entry.owned,
    baselineAt,
    readAt: now,
    read,
    carried: carriedOver(before?.read ?? null, before?.carried ?? [], read, issues.partial),
    fields: entry.fields,
    fieldsProblem: entry.fieldsProblem,
    problem: null,
    excluded: null
  }
}

/**
 * The repositories the account owns, most recently updated first, as GitHub lists them to it: at
 * most {@link OWNED_MAX_PAGES} pages, and how many there are.
 */
export async function discoverOwned(
  gh: string,
  cwd: string,
  account: GitHubAccount
): Promise<{ owned: OwnedRepository[]; total: number } | { failed: AttentionProblem }> {
  const owned: OwnedRepository[] = []
  let total = 0
  let after: string | null = null
  for (let page = 0; page < OWNED_MAX_PAGES; page++) {
    const run = await runGh(gh, cwd, [
      'api',
      'graphql',
      '--hostname',
      account.host,
      '-f',
      `query=${OWNED_QUERY}`,
      ...(after === null ? [] : ['-f', `after=${after}`])
    ])
    if (run.exitCode !== 0 || run.timedOut) return { failed: problemOf(run) }
    const read = ownedPage(run.stdout)
    if (read === null || read.viewer !== account.login)
      return { failed: { kind: 'failed', message: UNKNOWN_ANSWER } }
    owned.push(...read.repositories)
    total = read.total
    after = read.next
    if (after === null) break
  }
  return { owned, total }
}

/**
 * Reads the account's incoming issues: the repositories it owns (forks with issues on included,
 * archived ones and those without issues left out) and those it tracks besides, none it stopped, in batches of
 * {@link ISSUE_BATCH} (see {@link incomingPlan}). A repository whose read fails keeps what was read
 * before, flagged.
 */
export async function refreshIncoming(
  gh: string,
  cwd: string,
  account: GitHubAccount,
  previous: IncomingState,
  tracking: Tracking,
  classify: (repository: string) => Classification,
  now: string,
  /** Asked before each request: GitHub isn't asked about one whose tracking changed meanwhile. */
  stillTracked: (repository: string) => boolean = () => true
): Promise<IncomingState | { failed: AttentionProblem }> {
  const discovered = await discoverOwned(gh, cwd, account)
  if ('failed' in discovered) return discovered
  const { owned, total } = discovered
  const { repositories, toRead } = incomingPlan({
    owned,
    total,
    previous,
    tracking,
    classify,
    now
  })
  for (let start = 0; start < toRead.length; start += ISSUE_BATCH) {
    const batch = toRead
      .slice(start, start + ISSUE_BATCH)
      .filter((each) => stillTracked(each.repository))
    if (batch.length === 0) continue
    const run = await runGh(gh, cwd, [
      'api',
      'graphql',
      '--hostname',
      account.host,
      '-f',
      `query=${issuesQuery(batch.length)}`,
      // -f passes text as is; -F would read a value starting with @ as a file.
      ...batch.flatMap((each, index) => {
        const [owner = '', name = ''] = each.repository.split('/')
        return ['-f', `o${index}=${owner}`, '-f', `n${index}=${name}`]
      })
    ])
    // A repository GitHub can't find fails the request but leaves the others' answers.
    const answer = run.timedOut ? null : issuesAnswer(run.stdout, batch.length)
    const failed =
      answer === null
        ? problemText(
            run.exitCode === 0 ? { kind: 'failed', message: UNKNOWN_ANSWER } : problemOf(run)
          )
        : answer.viewer === account.login
          ? null
          : UNKNOWN_ANSWER
    batch.forEach((entry, index) => {
      const key = entry.repository.toLowerCase()
      repositories[key] = repositoryRead({
        account,
        entry,
        before: previous.repositories[key],
        read: failed === null ? (answer?.repositories[index] ?? null) : null,
        failed,
        now
      })
    })
  }
  return { syncedAt: now, problem: null, owned, ownedTotal: total, repositories }
}

/**
 * The repositories the account owns as far as is known: those discovery listed, then those a
 * discovery stopping short didn't reach whose earlier read is kept and shown. Both are tracked as
 * owned, so both can be stopped, and every read takes the same list.
 */
export function ownedKnown(state: IncomingState): Pick<OwnedRepository, 'repository'>[] {
  const listed = new Set(state.owned.map((each) => each.repository.toLowerCase()))
  // Only its name is known for sure: discovery's other facts about it aren't made up.
  const kept = Object.entries(state.repositories).flatMap(([key, each]) =>
    each.owned && !listed.has(key) ? [{ repository: each.repository }] : []
  )
  return [...state.owned.map(({ repository }) => ({ repository })), ...kept]
}

/** The state without what was read of a repository: one stopped goes at once, read or not. */
export function withoutRepository(state: IncomingState, repository: string): IncomingState {
  const key = repository.toLowerCase()
  if (state.repositories[key] === undefined) return state
  const { [key]: _gone, ...repositories } = state.repositories
  return { ...state, repositories }
}

/** Whether the latest read saw everything: every owned repository, every tracked one, in full. */
export function incomingComplete(state: IncomingState, account: GitHubAccount): boolean {
  return (
    state.syncedAt !== null &&
    state.owned.length >= state.ownedTotal &&
    state.problem === null &&
    Object.values(state.repositories).every(
      (each) =>
        each.excluded !== null ||
        (each.problem === null &&
          each.read !== null &&
          incomingIssues({
            account,
            repository: each.repository,
            read: each.read,
            carried: each.carried,
            fields: each.fields,
            fieldsProblem: each.fieldsProblem,
            baselineAt: each.baselineAt,
            confirmed: true
          })?.partial === false)
    )
  )
}

/**
 * The account's incoming issues and what they were read from, of the repositories it tracks now.
 * When the latest read failed as a whole, or failed for a repository, what is listed of it isn't
 * confirmed. One tracked and not read yet is listed unread: never as clear.
 */
export function incomingView(
  account: GitHubAccount,
  state: IncomingState,
  tracking: Tracking
): { items: IssueItem[]; overview: IncomingOverview } {
  const { problem } = state
  const items: IssueItem[] = []
  const repositories: IncomingRepository[] = []
  const explicit = new Set(tracking.tracked.map((name) => name.toLowerCase()))
  // A read that kept no id (none open, or from before ids were kept) is known by discovery's.
  const ownedIds = new Map(state.owned.map((each) => [each.repository.toLowerCase(), each.id]))
  for (const [key, each] of Object.entries(state.repositories)) {
    // Stopped, or neither owned nor tracked any more: nothing of it shows, whatever was kept.
    if (isStopped(tracking, each.repository) || (!each.owned && !explicit.has(key))) continue
    const read =
      each.read === null || each.excluded !== null
        ? null
        : incomingIssues({
            account,
            repository: each.repository,
            read: each.read,
            carried: each.carried,
            fields: each.fields,
            fieldsProblem: each.fieldsProblem,
            baselineAt: each.baselineAt,
            confirmed: each.problem === null && problem === null
          })
    if (read !== null) items.push(...read.items)
    const id = each.read?.['id']
    repositories.push({
      repository: each.repository,
      // Excluded, nothing was kept of it but the id of the answer that excluded it.
      id: safeNodeId(id) ? id : (ownedIds.get(key) ?? each.id ?? null),
      owned: each.owned,
      tracked: explicit.has(key),
      readAt: each.readAt,
      baselineAt: each.read === null ? null : each.baselineAt,
      evidence: read?.evidence ?? null,
      partial: read?.partial ?? false,
      problem:
        each.problem ??
        (each.read !== null && each.excluded === null && read === null
          ? 'What was read of it can’t be shown.'
          : null),
      excluded: each.excluded
    })
  }
  // Tracked ones not read yet are listed too, so a new one shows, unread, before the next refresh.
  for (const repository of tracking.tracked)
    if (
      state.repositories[repository.toLowerCase()] === undefined &&
      !isStopped(tracking, repository)
    )
      repositories.push({
        repository,
        id: null,
        owned: false,
        tracked: true,
        readAt: null,
        baselineAt: null,
        evidence: null,
        partial: false,
        problem: null,
        excluded: null
      })
  return {
    items,
    overview: {
      syncedAt: state.syncedAt,
      problem,
      owned: state.owned,
      ownedTotal: state.ownedTotal,
      stopped: [...tracking.stopped],
      repositories: repositories.toSorted((a, b) =>
        a.repository.toLowerCase().localeCompare(b.repository.toLowerCase())
      )
    }
  }
}
