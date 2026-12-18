import { isPlainObject } from '../../shared/plain-object'
import {
  ACTIONS_JOBS_READ,
  ACTIONS_PAGES_READ,
  ACTIONS_RUNS_PAGE,
  type ActionsGap,
  type ActionsJob,
  type ActionsRun,
  type ActionsState
} from '../../shared/repository-actions-api'
import { credentialFreeText } from './github-text'
import { redactedText } from './pull-request-attention'
import { instant } from './authored-issues'
import { parsed, positive, type RepositoryIdentity } from './repository-rest'

/** The REST path of a page of the repository's runs, newest first. */
export const runsPath = (repository: string, page: number): string =>
  `repos/${repository}/actions/runs?per_page=${ACTIONS_RUNS_PAGE}&page=${page}`

/** The REST path of the jobs of one attempt of a run: that attempt's, never the latest's. */
export const jobsPath = (repository: string, run: number, attempt: number): string =>
  `repos/${repository}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=${ACTIONS_JOBS_READ}`

/** An attempt's page, from the host, the repository's name and the ids read: never a link GitHub gave. */
const attemptUrl = (host: string, repository: string, run: number, attempt: number): string =>
  `https://${host}/${repository}/actions/runs/${run}/attempts/${attempt}`

/** Statuses a run or job has before it completes. */
const PENDING: Readonly<Record<string, ActionsState>> = {
  requested: 'queued',
  queued: 'queued',
  pending: 'queued',
  waiting: 'waiting',
  in_progress: 'running'
}

/** Conclusions of a completed run or job. */
const CONCLUDED: Readonly<Record<string, ActionsState>> = {
  success: 'passed',
  failure: 'failed',
  timed_out: 'failed',
  startup_failure: 'failed',
  cancelled: 'cancelled',
  skipped: 'skipped',
  neutral: 'neutral',
  action_required: 'action-required',
  stale: 'stale'
}

/**
 * A run's or job's state, only from a pair GitHub documents: a pending status without a
 * conclusion, or `completed` with a known one. Null for anything else.
 */
function actionsState(status: unknown, conclusion: unknown): ActionsState | null {
  if (typeof status !== 'string') return null
  if (status !== 'completed')
    return Object.hasOwn(PENDING, status) && conclusion === null ? (PENDING[status] ?? null) : null
  return typeof conclusion === 'string' && Object.hasOwn(CONCLUDED, conclusion)
    ? (CONCLUDED[conclusion] ?? null)
    : null
}

/**
 * Free text from GitHub fit to keep: links without their queries and credentials redacted first
 * ({@link redactedText}), then on one line and cut to `limit`.
 */
function shown(value: string, limit: number): string {
  const line = redactedText(value).replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

/** A name kept only as GitHub gave it: one that would need redacting isn't kept at all. */
const plainName = (value: unknown, limit: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= limit &&
  credentialFreeText(value) === value

/**
 * A branch or tag name fit to show as given: letters, digits and the punctuation refs use, so no
 * whitespace, control characters, `~^:?*[\\` or `@{`; no `..`; nothing a link or credential could
 * hide in. A ref that isn't one is no ref: the run is left out, never shown with its ref rewritten.
 */
const usableRef = (value: unknown): value is string =>
  plainName(value, REF_LIMIT) &&
  /^[\p{L}\p{N}._/+@#%&=,!'()-]+$/u.test(value) &&
  !value.includes('..') &&
  !value.startsWith('/') &&
  !value.endsWith('/') &&
  redactedText(value) === value

const NAME_LIMIT = 120
const TITLE_LIMIT = 200
const REF_LIMIT = 255
const EVENT = /^[a-z][a-z_]{0,39}$/
const SHA = /^[0-9a-f]{40}$/

/** One listed run, or null when any field isn't in the form GitHub documents. */
function runOf(value: unknown, host: string, identity: RepositoryIdentity): ActionsRun | null {
  if (!isPlainObject(value)) return null
  const {
    id,
    run_number: number,
    run_attempt: attempt,
    name,
    display_title: title,
    event,
    head_branch: ref,
    head_sha: sha,
    status,
    conclusion
  } = value
  const state = actionsState(status, conclusion)
  const createdAt = instant(value['created_at'])
  const updatedAt = instant(value['updated_at'])
  if (
    !positive(id) ||
    !positive(number) ||
    !positive(attempt) ||
    typeof name !== 'string' ||
    typeof title !== 'string' ||
    typeof event !== 'string' ||
    !EVENT.test(event) ||
    !plainName(event, 40) ||
    (ref !== null && !usableRef(ref)) ||
    typeof sha !== 'string' ||
    !SHA.test(sha) ||
    state === null ||
    createdAt === null ||
    updatedAt === null
  )
    return null
  return {
    id,
    number,
    attempt,
    workflow: shown(name, NAME_LIMIT),
    title: shown(title, TITLE_LIMIT),
    event,
    ref,
    sha,
    state,
    createdAt,
    updatedAt,
    url: attemptUrl(host, identity.repository, id, attempt)
  }
}

export type RunsPage = {
  total: number
  /** One per run id, at the newest attempt the page lists. */
  runs: ActionsRun[]
  /** Entries left out: not in a form this app knows. */
  malformed: number
  /** Entries of a run the page lists twice, left out for its newest. */
  duplicates: number
}

/**
 * A page of `GET repos/owner/repo/actions/runs`, its runs checked to be of `identity` (by id and
 * name): 'foreign' when one isn't, so nothing of the page is kept. Null when it isn't an answer.
 */
export function runsPage(
  json: string,
  host: string,
  identity: RepositoryIdentity
): RunsPage | 'foreign' | null {
  const value = parsed(json)
  if (!isPlainObject(value)) return null
  const { total_count: total, workflow_runs: entries } = value
  if (
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Array.isArray(entries) ||
    entries.length > ACTIONS_RUNS_PAGE ||
    entries.length > total
  )
    return null
  const runs = new Map<number, ActionsRun>()
  let malformed = 0
  let duplicates = 0
  for (const entry of entries) {
    const repository = isPlainObject(entry) ? entry['repository'] : null
    // A run that doesn't say which repository it ran in isn't shown as this one's.
    if (!isPlainObject(repository)) {
      malformed++
      continue
    }
    if (
      repository['id'] !== identity.id ||
      typeof repository['full_name'] !== 'string' ||
      repository['full_name'].toLowerCase() !== identity.repository.toLowerCase()
    )
      return 'foreign'
    const run = runOf(entry, host, identity)
    if (run === null) {
      malformed++
      continue
    }
    const before = runs.get(run.id)
    if (before !== undefined) duplicates++
    if (before === undefined || run.attempt > before.attempt) runs.set(run.id, run)
  }
  return { total, runs: [...runs.values()], malformed, duplicates }
}

/** What a listing knows of its pages: which runs at which attempt, and what it may have missed. */
export type Paging = {
  pages: number
  /** GitHub's count by the latest page read; null before the first. */
  total: number | null
  /** Run id → the attempt last listed. */
  listed: Map<number, number>
  more: boolean
  gaps: Set<ActionsGap>
}

/**
 * Takes page `page` into `paging` and returns the runs to show from it: those listed for the first
 * time or at a newer attempt. Pages shift as runs start, so a run met again, at any attempt, means
 * drift; continuation counts every entry GitHub sent, a run sent twice too.
 */
export function pageListed(paging: Paging, answer: RunsPage, page: number): ActionsRun[] {
  if (paging.total !== null && answer.total !== paging.total) paging.gaps.add('drift')
  if (answer.duplicates > 0) paging.gaps.add('drift')
  const runs: ActionsRun[] = []
  for (const run of answer.runs) {
    const before = paging.listed.get(run.id)
    if (before !== undefined) paging.gaps.add('drift')
    if (before !== undefined && run.attempt <= before) continue
    paging.listed.set(run.id, run.attempt)
    runs.push(run)
  }
  if (answer.malformed > 0) paging.gaps.add('malformed')
  const entries = answer.runs.length + answer.malformed + answer.duplicates
  paging.pages = page
  paging.total = answer.total
  const beyond = entries === ACTIONS_RUNS_PAGE && page * ACTIONS_RUNS_PAGE < answer.total
  paging.more = beyond && page < ACTIONS_PAGES_READ
  if (beyond && !paging.more) paging.gaps.add('limit')
  // A short page where GitHub counts more: the count moved while it read.
  if (entries < ACTIONS_RUNS_PAGE && (page - 1) * ACTIONS_RUNS_PAGE + entries < answer.total)
    paging.gaps.add('drift')
  // More entries by this page than GitHub counts, or more runs listed: the window moved under it.
  if ((page - 1) * ACTIONS_RUNS_PAGE + entries > answer.total || paging.listed.size > answer.total)
    paging.gaps.add('drift')
  return runs
}

export type JobsPage = { total: number; jobs: ActionsJob[]; malformed: number }

/**
 * The jobs of `GET .../runs/{run}/attempts/{attempt}/jobs`: every one must name that run and
 * attempt, each once, and no more than GitHub counts, or nothing of the answer is kept (null, as
 * for an answer in another form).
 */
export function jobsPage(json: string, run: number, attempt: number): JobsPage | null {
  const value = parsed(json)
  if (!isPlainObject(value)) return null
  const { total_count: total, jobs: entries } = value
  if (
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Array.isArray(entries) ||
    entries.length > ACTIONS_JOBS_READ ||
    entries.length > total
  )
    return null
  const jobs: ActionsJob[] = []
  const ids = new Set<number>()
  let malformed = 0
  for (const entry of entries) {
    if (!isPlainObject(entry) || entry['run_id'] !== run || entry['run_attempt'] !== attempt)
      return null
    const { id, name, status, conclusion } = entry
    // Only a real id can be listed twice: one missing or not positive is just a malformed job.
    if (!positive(id)) {
      malformed++
      continue
    }
    if (ids.has(id)) return null
    ids.add(id)
    const state = actionsState(status, conclusion)
    if (typeof name !== 'string' || state === null) malformed++
    else jobs.push({ id, name: shown(name, NAME_LIMIT), state })
  }
  return { total, jobs, malformed }
}
