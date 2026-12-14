import type { AttentionProblem, GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import {
  HEALTH_READ_LIMIT,
  type HealthEntry,
  type RepositoryHealthSource
} from '../../shared/repository-health-api'
import { repositoryHealth, storedAnswer } from './default-branch-health'
import { githubText, safeRepository } from './github-text'
import { problemText, problemValue } from './incoming-sources'
import { knownHost, knownLogin } from './pull-request-attention'

/**
 * A repository as last read: its answer as stored ({@link storedAnswer}), so a cached one is
 * checked again like a fresh one and holds nothing that wasn't validated.
 */
type StoredEntry = {
  repository: string
  readAt: string | null
  answer: Record<string, unknown> | null
  problem: string | null
}

/** One account's default branches as kept between refreshes. */
export type HealthState = {
  syncedAt: string | null
  problem: AttentionProblem | null
  /** By `owner/repo` in lower case. */
  entries: Record<string, StoredEntry>
}

export const NO_HEALTH: HealthState = { syncedAt: null, problem: null, entries: {} }

const text = (value: unknown): value is string => typeof value === 'string'

const INACCESSIBLE = 'The signed-in account can’t read it, or it was renamed, moved or deleted.'
const UNKNOWN_FORM = 'GitHub answered in a form this app does not know.'
const PAST_LIMIT = `Not read: a refresh reads at most ${HEALTH_READ_LIMIT} repositories.`
/** Why a refresh stopped, in the app's words: the only problem texts kept. */
export const UNKNOWN_ANSWER =
  'GitHub answered for another account, or in a form this app does not know.'
const PROBLEMS: ReadonlySet<string> = new Set([
  INACCESSIBLE,
  UNKNOWN_FORM,
  UNKNOWN_ANSWER,
  problemText({ kind: 'rate-limited' }),
  problemText({ kind: 'offline' }),
  'gh is signed out.'
])
const knownProblem = (value: string): boolean =>
  PROBLEMS.has(value) || /^gh exited with (\d{1,3}|no code)\.$/.test(value)

/** A time as the app writes it; null when it isn't one. */
const timeOf = (value: unknown): string | null =>
  text(value) &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) &&
  !Number.isNaN(Date.parse(value))
    ? value
    : null

function entryOf(value: unknown, host: string): StoredEntry | null {
  if (!isPlainObject(value)) return null
  const { repository, problem } = value
  if (!safeRepository(repository)) return null
  const answer = storedAnswer(value['answer'], repository, host)
  return {
    repository,
    // A read whose answer isn't kept is no read.
    readAt: answer === null ? null : timeOf(value['readAt']),
    answer,
    problem: text(problem) && knownProblem(problem) ? problem : null
  }
}

/** A refresh's problem read back: only one in the app's words. */
function healthProblemOf(value: unknown): AttentionProblem | null {
  const problem = problemValue(value)
  return problem?.kind === 'failed' && !knownProblem(problem.message) ? null : problem
}

/**
 * Saved state of an account on `host` read back: each answer checked and stored again as a fresh
 * one would be, a damaged entry dropped, the whole when it isn't one.
 */
function healthStateOf(value: unknown, host: string): HealthState {
  if (!isPlainObject(value) || !isPlainObject(value['entries'])) return NO_HEALTH
  const entries = Object.values(value['entries']).flatMap((each) => {
    const entry = entryOf(each, host)
    return entry === null ? [] : [[entry.repository.toLowerCase(), entry] as const]
  })
  return {
    syncedAt: timeOf(value['syncedAt']),
    problem: healthProblemOf(value['problem']),
    entries: Object.fromEntries(entries)
  }
}

/**
 * What one batch's answer makes of a repository: its answer when GitHub gave one for it, else the
 * earlier one kept, unconfirmed, with why.
 */
export function entryRead({
  repository,
  before,
  answer,
  failed,
  host,
  now
}: {
  repository: string
  before: StoredEntry | undefined
  /** Its part of the batch's answer; null when GitHub left it out. */
  answer: unknown
  /** Why the batch as a whole wasn't read, in the app's words. */
  failed: string | null
  host: string
  now: string
}): StoredEntry {
  const kept = (problem: string): StoredEntry => ({
    repository,
    readAt: before?.readAt ?? null,
    answer: before?.answer ?? null,
    problem
  })
  if (failed !== null) return kept(failed)
  if (answer === null) return kept(INACCESSIBLE)
  const stored = storedAnswer(answer, repository, host)
  if (stored === null) return kept(UNKNOWN_FORM)
  return { repository, readAt: now, answer: stored, problem: null }
}

/**
 * The account's default branches for the repositories it reads now (`targets`, in order), from
 * what was kept: a repository no longer owned or pinned isn't shown, one past the limit says so.
 */
export function healthSource(
  account: GitHubAccount,
  state: HealthState,
  targets: readonly string[]
): RepositoryHealthSource {
  const entries = targets.map((repository, index): HealthEntry => {
    const stored = state.entries[repository.toLowerCase()]
    const health =
      stored?.answer === null || stored === undefined
        ? null
        : repositoryHealth(stored.answer, repository, account.host)
    const problem =
      index >= HEALTH_READ_LIMIT
        ? PAST_LIMIT
        : stored !== undefined && stored.answer !== null && health === null
          ? UNKNOWN_FORM
          : (stored?.problem ?? null)
    return {
      repository: health?.repository ?? stored?.repository ?? repository,
      readAt: health === null ? null : (stored?.readAt ?? null),
      health,
      problem
    }
  })
  return {
    account,
    syncedAt: state.syncedAt,
    problem: state.problem,
    entries,
    unread: Math.max(0, targets.length - HEALTH_READ_LIMIT)
  }
}

/** The state with only the repositories read now, so one no longer owned or pinned is let go. */
export const healthPruned = (state: HealthState, targets: readonly string[]): HealthState => {
  const keys = new Set(targets.map((each) => each.toLowerCase()))
  return {
    ...state,
    entries: Object.fromEntries(Object.entries(state.entries).filter(([key]) => keys.has(key)))
  }
}

const FILE_VERSION = 1

/** An account's key in the file and between refreshes: host and login. */
export const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

/** The cache file's contents for these accounts' states. */
export function healthFile(saved: ReadonlyMap<string, HealthState>): string {
  const accounts = [...saved].map(([key, state]) => {
    const [host = '', login = ''] = key.split(' ')
    return { host, login, ...state }
  })
  return `${JSON.stringify({ version: FILE_VERSION, accounts })}\n`
}

/** The cache file read back, by {@link accountKey}: an account on a host gh can't use is dropped. */
export function healthStatesOf(contents: string): Map<string, HealthState> {
  let data: unknown = null
  try {
    data = JSON.parse(contents)
  } catch {
    return new Map()
  }
  const saved = isPlainObject(data) && Array.isArray(data['accounts']) ? data['accounts'] : []
  return new Map(
    saved.flatMap((each) => {
      if (!isPlainObject(each)) return []
      const { host, login } = each
      if (typeof host !== 'string' || !knownHost(host) || typeof login !== 'string') return []
      // A login as gh confirms them (managed users' have an underscore), nothing shaped like a credential.
      if (!knownLogin(login) || login.length > 100 || githubText(login) !== login) return []
      return [[accountKey({ host, login }), healthStateOf(each, host)] as const]
    })
  )
}
