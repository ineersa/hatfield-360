import {
  ACTIONS_PAGES_READ,
  ACTIONS_RUNS_PAGE,
  type ActionsGap,
  type ActionsJobs,
  type ActionsListing,
  type ActionsRun
} from '../../shared/repository-actions-api'
import { featureBoundary, featureRun } from '../settings/feature-context'
import { jobsPage, jobsPath, runsPage, runsPath } from './actions-runs'
import {
  type ReadRefusal,
  readIdentity,
  repositoryTarget,
  type RepositoryTarget,
  restGet,
  stillTarget,
  targetRequest
} from './repository-reads'
import type { RepositoryIdentity } from './repository-rest'

/**
 * A page's listing of one repository's recent runs, in memory only: which runs and attempts it
 * listed, never what they say. One per page (renderer), the latest replacing any earlier one.
 */
type Listing = {
  id: number
  owner: number
  /** The GitHub feature run it began in: none outlives GitHub being turned off. */
  run: string
  target: RepositoryTarget | null
  identity: RepositoryIdentity | null
  pages: number
  total: number | null
  /** Run id → the attempt last listed. */
  listed: Map<number, number>
  more: boolean
  gaps: Set<ActionsGap>
  busy: boolean
}

const listings = new Map<number, Listing>()
let issued = 0

/** Forgets every listing: GitHub turned off. */
export function forgetActionsListings(): void {
  listings.clear()
}

/** Forgets the page's listing: the page is gone. */
export function forgetPageListing(owner: number): void {
  listings.delete(owner)
}

const current = (listing: Listing): boolean =>
  listings.get(listing.owner) === listing && listing.run === featureRun()

/** Drops the listing unless a newer one replaced it. */
function drop(listing: Listing): void {
  if (listings.get(listing.owner) === listing) listings.delete(listing.owner)
}

const CHANGED = { status: 'problem', problem: 'changed' } as const

/**
 * Between gh calls: still the page's latest listing of this GitHub run, for the target confirmed
 * again now. Null to go on; otherwise the answer to give instead, and nothing more is asked.
 */
async function recheck(
  listing: Listing,
  target: RepositoryTarget
): Promise<{ status: 'refused'; reason: ReadRefusal } | typeof CHANGED | null> {
  featureBoundary()
  if (!current(listing)) return CHANGED
  const still = await stillTarget(target)
  featureBoundary()
  if (!current(listing) || still === 'changed') return CHANGED
  return still === null ? null : { status: 'refused', reason: still }
}

/**
 * Runs one request of the listing: nothing while another runs, and any end but an answer (a
 * refusal, a failure, a change) drops the listing, so nothing earlier is shown as current.
 */
async function step<T extends { status: string }>(
  listing: Listing,
  work: () => Promise<T>
): Promise<T | { status: 'busy' }> {
  if (listing.busy) return { status: 'busy' }
  listing.busy = true
  try {
    const answer = await work()
    if (answer.status !== 'ready' && answer.status !== 'not-listed') drop(listing)
    return answer
  } catch (error) {
    drop(listing)
    throw error
  } finally {
    listing.busy = false
  }
}

/** Reads the listing's next page: the runs it lists for the first time, or at a newer attempt. */
async function readPage(listing: Listing, target: RepositoryTarget): Promise<ActionsListing> {
  const identity = await readIdentity(target)
  const afterIdentity = await recheck(listing, target)
  if (afterIdentity !== null) return afterIdentity
  if ('refused' in identity) return { status: 'refused', reason: identity.refused }
  if ('problem' in identity) return { status: 'problem', problem: identity.problem }
  if (listing.identity !== null && listing.identity.id !== identity.identity.id)
    return { status: 'problem', problem: 'moved' }
  const page = listing.pages + 1
  const read = await restGet(target, runsPath(identity.identity.repository, page))
  const afterRuns = await recheck(listing, target)
  if (afterRuns !== null) return afterRuns
  if ('problem' in read) return { status: 'problem', problem: read.problem }
  const answer = runsPage(read.json, target.account.host, identity.identity)
  if (answer === 'foreign') return { status: 'problem', problem: 'moved' }
  if (answer === null) return { status: 'problem', problem: 'unknown-form' }
  // Runs started since the first page shift the later ones: some come again, some are skipped.
  if (listing.total !== null && answer.total !== listing.total) listing.gaps.add('drift')
  if (answer.duplicates > 0) listing.gaps.add('drift')
  const runs: ActionsRun[] = []
  for (const run of answer.runs) {
    const before = listing.listed.get(run.id)
    if (before !== undefined && run.attempt <= before) {
      listing.gaps.add('drift')
      continue
    }
    listing.listed.set(run.id, run.attempt)
    runs.push(run)
  }
  if (answer.malformed > 0) listing.gaps.add('malformed')
  const entries = answer.runs.length + answer.malformed
  listing.identity = identity.identity
  listing.pages = page
  listing.total = answer.total
  const beyond = entries === ACTIONS_RUNS_PAGE && page * ACTIONS_RUNS_PAGE < answer.total
  listing.more = beyond && page < ACTIONS_PAGES_READ
  if (beyond && !listing.more) listing.gaps.add('limit')
  // A short page where GitHub counts more: the count moved while it read.
  if (entries < ACTIONS_RUNS_PAGE && (page - 1) * ACTIONS_RUNS_PAGE + entries < answer.total)
    listing.gaps.add('drift')
  return {
    status: 'ready',
    listing: listing.id,
    repository: identity.identity.repository,
    runs,
    total: answer.total,
    pages: page,
    more: listing.more,
    gaps: [...listing.gaps],
    readAt: new Date().toISOString()
  }
}

/**
 * Starts the page's listing of the repository's runs and reads the first page. Main decides
 * whether the repository is read; the listing replaces any earlier one of the page at once.
 */
export async function openActionsRuns(owner: number, request: unknown): Promise<ActionsListing> {
  const asked = targetRequest(request)
  if (asked === null) throw new Error('Invalid repository.')
  // Taken before anything waits (an async function runs to its first await at once): an
  // earlier listing's answers are already late.
  const listing: Listing = {
    id: ++issued,
    owner,
    run: featureRun(),
    target: null,
    identity: null,
    pages: 0,
    total: null,
    listed: new Map(),
    more: false,
    gaps: new Set(),
    busy: false
  }
  listings.set(owner, listing)
  return step(listing, async (): Promise<ActionsListing> => {
    const target = await repositoryTarget(asked.account, asked.repository)
    featureBoundary()
    if (!current(listing)) return CHANGED
    if ('refused' in target) return { status: 'refused', reason: target.refused }
    listing.target = target
    return readPage(listing, target)
  })
}

/** The listing asked for, if it is the page's latest; null for an earlier one, left as is. */
function latest(owner: number, request: unknown): Listing | null {
  const listing = listings.get(owner)
  return listing !== undefined &&
    listing.id === request &&
    current(listing) &&
    listing.target !== null
    ? listing
    : null
}

/** Reads the listing's next page, at most {@link ACTIONS_PAGES_READ}. */
export async function moreActionsRuns(owner: number, request: unknown): Promise<ActionsListing> {
  const listing = latest(owner, request)
  if (listing === null) return CHANGED
  const { target } = listing
  if (target === null || !listing.more) throw new Error('No more runs to read.')
  return step(listing, async () => (await recheck(listing, target)) ?? readPage(listing, target))
}

/**
 * Reads the jobs of a run the listing shows, at the attempt it shows: never the latest attempt's
 * when it lists an earlier one, nor any run it didn't list.
 */
export async function readActionsJobs(
  owner: number,
  request: unknown,
  run: unknown,
  attempt: unknown
): Promise<ActionsJobs> {
  const listing = latest(owner, request)
  if (listing === null) return CHANGED
  if (typeof run !== 'number' || typeof attempt !== 'number' || listing.listed.get(run) !== attempt)
    return { status: 'not-listed' }
  const { target, identity: listed } = listing
  if (target === null || listed === null) return CHANGED
  return step(listing, async (): Promise<ActionsJobs> => {
    const before = await recheck(listing, target)
    if (before !== null) return before
    // The name may now be another repository's: only the same one, by id, is asked about.
    const identity = await readIdentity(target)
    const afterIdentity = await recheck(listing, target)
    if (afterIdentity !== null) return afterIdentity
    if ('refused' in identity) return { status: 'refused', reason: identity.refused }
    if ('problem' in identity) return { status: 'problem', problem: identity.problem }
    if (identity.identity.id !== listed.id) return { status: 'problem', problem: 'moved' }
    const read = await restGet(target, jobsPath(identity.identity.repository, run, attempt))
    const afterJobs = await recheck(listing, target)
    if (afterJobs !== null) return afterJobs
    if ('problem' in read) return { status: 'problem', problem: read.problem }
    const answer = jobsPage(read.json, run, attempt)
    if (answer === null) return { status: 'problem', problem: 'unknown-form' }
    // A newer attempt listed meanwhile: this one's jobs aren't shown as the run's.
    if (listing.listed.get(run) !== attempt) return { status: 'not-listed' }
    return {
      status: 'ready',
      run,
      attempt,
      jobs: answer.jobs,
      total: answer.total,
      malformed: answer.malformed,
      readAt: new Date().toISOString()
    }
  })
}

/** Forgets the listing, unless the page has a newer one. */
export function closeActionsRuns(owner: number, request: unknown): void {
  const listing = listings.get(owner)
  if (listing !== undefined && listing.id === request) listings.delete(owner)
}
