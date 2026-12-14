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
import { githubText } from './github-text'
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
  safeRepository,
  storedRepository
} from './incoming-issues'

/** A repository the user tracks for an account, on that account's host; `field` names its workflow field. */
export type Pin = { repository: string; field: string | null }

/** At most this many repositories are pinned per account. */
export const PIN_LIMIT = 50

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
  /** Why what is shown of it wasn't confirmed by the latest read; null when it was. */
  problem: string | null
  /** Archived, or with issues off: nothing of it is read or shown. */
  excluded: 'archived' | 'issues-off' | null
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

/** Why a pin can't be kept, or null: a name GitHub could have, nothing shaped like a credential. */
export function pinProblem(repository: unknown, field: unknown): string | null {
  if (!safeRepository(repository))
    return text(repository) && githubText(repository) !== repository
      ? 'That repository name looks like a credential.'
      : 'Name the repository as owner/repo.'
  if (field === null) return null
  if (!text(field) || field.trim() !== field || field === '' || field.length > 256)
    return 'Name the workflow field exactly, or leave it empty.'
  if (githubText(field) !== field) return 'That field name looks like a credential.'
  return null
}

/** Saved pins, the damaged ones dropped. */
export function pinsOf(value: unknown): Pin[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((each) => {
    if (!isPlainObject(each)) return []
    const { repository, field } = each
    return text(repository) && pinProblem(repository, field ?? null) === null
      ? [{ repository, field: text(field) ? field : null }]
      : []
  })
}

function ownedOf(value: unknown): OwnedRepository | null {
  if (!isPlainObject(value)) return null
  const { repository, fork, archived, issuesEnabled, openIssues } = value
  if (!safeRepository(repository)) return null
  if (typeof fork !== 'boolean' || typeof archived !== 'boolean') return null
  if (typeof issuesEnabled !== 'boolean' || typeof openIssues !== 'number') return null
  return { repository, fork, archived, issuesEnabled, openIssues }
}

/** Carried issue nodes read back through the kept fields. */
function carriedNodes(carried: unknown[]): unknown[] {
  const issues = storedRepository({ issues: { nodes: carried } })?.['issues']
  const nodes = isPlainObject(issues) ? issues['nodes'] : null
  return Array.isArray(nodes) ? nodes : []
}

const EXCLUSIONS = ['archived', 'issues-off'] as const

function repositoryStateOf(value: unknown): RepositoryState | null {
  if (!isPlainObject(value)) return null
  const { repository, owned, baselineAt, readAt, read, carried, fields, problem } = value
  if (!safeRepository(repository) || typeof owned !== 'boolean') return null
  if (!text(baselineAt) || Number.isNaN(Date.parse(baselineAt))) return null
  if ((readAt !== null && !text(readAt)) || (problem !== null && !text(problem))) return null
  if (!Array.isArray(carried) || !names(fields)) return null
  const excluded = EXCLUSIONS.find((each) => each === value['excluded']) ?? null
  // Read back through the kept fields again: nothing else of the file reaches the queue.
  const stored = read === null || excluded !== null ? null : storedRepository(read)
  return {
    repository,
    owned,
    baselineAt,
    readAt: stored === null && excluded === null ? null : readAt,
    read: stored,
    carried: excluded === null ? carriedNodes(carried) : [],
    fields,
    problem: problem === null ? null : githubText(problem),
    excluded
  }
}

export function problemValue(value: unknown): AttentionProblem | null {
  if (!isPlainObject(value)) return null
  const { kind, message } = value
  if (kind === 'rate-limited' || kind === 'offline') return { kind }
  return kind === 'failed' && text(message) ? { kind, message: githubText(message) } : null
}

/** Saved incoming state; a damaged part is dropped, the whole when it isn't one. */
export function incomingStateOf(value: unknown): IncomingState {
  if (!isPlainObject(value)) return NO_INCOMING
  const { syncedAt, owned, ownedTotal, repositories } = value
  if ((syncedAt !== null && !text(syncedAt)) || !Array.isArray(owned)) return NO_INCOMING
  if (typeof ownedTotal !== 'number' || !isPlainObject(repositories)) return NO_INCOMING
  const kept = owned.map(ownedOf)
  return {
    syncedAt,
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
type Tracked = { repository: string; owned: boolean; fields: string[] }

const NOT_REACHED =
  'The latest read of your repositories stopped short of it: what is shown was read before.'
const INACCESSIBLE = 'The signed-in account can’t read it, or it was renamed, moved or deleted.'
const UNKNOWN_FORM = 'GitHub answered in a form this app does not know.'

/** A repository nothing is read of: archived, or with issues off. */
const excludedState = (
  entry: Tracked,
  before: RepositoryState | undefined,
  excluded: 'archived' | 'issues-off',
  now: string
): RepositoryState => ({
  repository: entry.repository,
  owned: entry.owned,
  baselineAt: baselineOf(before, now),
  readAt: now,
  read: null,
  carried: [],
  fields: entry.fields,
  problem: null,
  excluded
})

/**
 * What a refresh reads, from what discovery found (`owned`, of `total`), the pins and what was read
 * before: repositories it settles without asking GitHub (archived or issues off; a confirmed zero
 * open issues; owned ones a discovery stopping short didn't reach, kept unconfirmed), and those to
 * read. A pin is read whatever discovery reached, unless discovery found it archived or issues off.
 */
export function incomingPlan(input: {
  owned: readonly OwnedRepository[]
  total: number
  previous: IncomingState
  pins: readonly Pin[]
  /** The workflow field the workspace's settings name for `owner/repo` in lower case. */
  workspaceFields: ReadonlyMap<string, string>
  now: string
}): { repositories: Record<string, RepositoryState>; toRead: Tracked[] } {
  const { owned, previous, pins, workspaceFields, now } = input
  const pinned = new Map(pins.map((pin) => [pin.repository.toLowerCase(), pin]))
  const discovered = new Set(owned.map((each) => each.repository.toLowerCase()))
  const complete = owned.length >= input.total
  const fieldsFor = (name: string): string[] => {
    const named = [
      pinned.get(name.toLowerCase())?.field ?? null,
      workspaceFields.get(name.toLowerCase()) ?? null
    ]
    return [...new Set(named.filter((each) => each !== null))]
  }
  const repositories: Record<string, RepositoryState> = {}
  const toRead: Tracked[] = []
  for (const each of owned) {
    const key = each.repository.toLowerCase()
    const entry = { repository: each.repository, owned: true, fields: fieldsFor(each.repository) }
    const before = previous.repositories[key]
    if (each.archived || !each.issuesEnabled) {
      // Listed only while pinned, so its pin can be seen and taken off.
      if (pinned.has(key))
        repositories[key] = excludedState(
          entry,
          before,
          each.archived ? 'archived' : 'issues-off',
          now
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
      problem: null,
      excluded: null
    }
  }
  for (const [key, pin] of pinned) {
    if (discovered.has(key)) continue
    const before = previous.repositories[key]
    toRead.push({
      repository: pin.repository,
      owned: !complete && before?.owned === true,
      fields: fieldsFor(pin.repository)
    })
  }
  // Owned repositories a discovery stopping short didn't reach keep what was read, unconfirmed.
  if (!complete)
    for (const [key, state] of Object.entries(previous.repositories))
      if (state.owned && !discovered.has(key) && !pinned.has(key))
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
  if (isArchived) return excludedState(named, before, 'archived', now)
  if (!hasIssuesEnabled) return excludedState(named, before, 'issues-off', now)
  const baselineAt = baselineOf(before, now)
  const issues = incomingIssues({
    account,
    repository: name,
    read,
    carried: [],
    fields: entry.fields,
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
    problem: null,
    excluded: null
  }
}

/**
 * Reads the account's incoming issues: the repositories it owns (forks with issues on included,
 * archived ones and those without issues left out) and those pinned, in batches of
 * {@link ISSUE_BATCH} (see {@link incomingPlan}). A repository whose read fails keeps what was read
 * before, flagged.
 */
export async function refreshIncoming(
  gh: string,
  cwd: string,
  account: GitHubAccount,
  previous: IncomingState,
  pins: readonly Pin[],
  workspaceFields: ReadonlyMap<string, string>,
  now: string
): Promise<IncomingState | { failed: AttentionProblem }> {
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
  const { repositories, toRead } = incomingPlan({
    owned,
    total,
    previous,
    pins,
    workspaceFields,
    now
  })
  for (let start = 0; start < toRead.length; start += ISSUE_BATCH) {
    const batch = toRead.slice(start, start + ISSUE_BATCH)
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
 * The state with a repository unpinned: one tracked only for its pin (not owned, or archived or
 * with issues off) goes at once, whatever a read under way or failing says.
 */
export function withoutPin(state: IncomingState, repository: string): IncomingState {
  const key = repository.toLowerCase()
  const each = state.repositories[key]
  if (each === undefined || (each.owned && each.excluded === null)) return state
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
            baselineAt: each.baselineAt,
            confirmed: true
          })?.partial === false)
    )
  )
}

/**
 * The account's incoming issues and what they were read from. When the latest read failed as a
 * whole, or failed for a repository, what is listed of it isn't confirmed.
 */
export function incomingView(
  account: GitHubAccount,
  state: IncomingState,
  pins: readonly Pin[]
): { items: IssueItem[]; overview: IncomingOverview } {
  const { problem } = state
  const items: IssueItem[] = []
  const repositories: IncomingRepository[] = []
  const pinned = new Map(pins.map((pin) => [pin.repository.toLowerCase(), pin]))
  for (const [key, each] of Object.entries(state.repositories)) {
    const read =
      each.read === null || each.excluded !== null
        ? null
        : incomingIssues({
            account,
            repository: each.repository,
            read: each.read,
            carried: each.carried,
            fields: each.fields,
            baselineAt: each.baselineAt,
            confirmed: each.problem === null && problem === null
          })
    if (read !== null) items.push(...read.items)
    repositories.push({
      repository: each.repository,
      owned: each.owned,
      pinned: pinned.has(key),
      pinnedField: pinned.get(key)?.field ?? null,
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
  // Pins not read yet are listed too, so a new one shows before the next refresh.
  for (const [key, pin] of pinned)
    if (state.repositories[key] === undefined)
      repositories.push({
        repository: pin.repository,
        owned: false,
        pinned: true,
        pinnedField: pin.field,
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
      repositories: repositories.toSorted((a, b) =>
        a.repository.toLowerCase().localeCompare(b.repository.toLowerCase())
      )
    }
  }
}
