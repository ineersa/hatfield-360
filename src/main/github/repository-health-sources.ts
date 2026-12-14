import type { AttentionProblem, GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import {
  HEALTH_READ_LIMIT,
  type HealthEntry,
  type RepositoryHealthSource
} from '../../shared/repository-health-api'
import { keptRepository, repositoryHealth } from './default-branch-health'
import { githubText } from './github-text'
import { safeRepository } from './incoming-issues'
import { problemValue } from './incoming-sources'

/** A repository as last read: GitHub's answer kept, so a cached one is checked like a fresh one. */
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

function entryOf(value: unknown): StoredEntry | null {
  if (!isPlainObject(value)) return null
  const { repository, readAt, problem } = value
  if (!safeRepository(repository) || (readAt !== null && !text(readAt))) return null
  if (problem !== null && !text(problem)) return null
  return {
    repository,
    readAt,
    answer: keptRepository(value['answer']),
    problem: problem === null ? null : githubText(problem)
  }
}

/** Saved state read back; a damaged entry is dropped, the whole when it isn't one. */
export function healthStateOf(value: unknown): HealthState {
  if (!isPlainObject(value) || !isPlainObject(value['entries'])) return NO_HEALTH
  const { syncedAt } = value
  if (syncedAt !== null && !text(syncedAt)) return NO_HEALTH
  const entries = Object.values(value['entries']).flatMap((each) => {
    const entry = entryOf(each)
    return entry === null ? [] : [[entry.repository.toLowerCase(), entry] as const]
  })
  return { syncedAt, problem: problemValue(value['problem']), entries: Object.fromEntries(entries) }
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
  answer: Record<string, unknown> | null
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
  if (repositoryHealth(answer, repository, host) === null) return kept(UNKNOWN_FORM)
  return { repository, readAt: now, answer, problem: null }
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
