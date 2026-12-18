import type { GitHubAccount } from '../../shared/github-attention-api'
import type { ActionsGap, ActionsJobs, ActionsListing } from '../../shared/repository-actions-api'
import { featureBoundary, featureRun } from '../settings/feature-context'
import { jobsPage, jobsPath, pageListed, runsPage, runsPath } from './actions-runs'
import {
  type ReadRefusal,
  readIdentity,
  readTicket,
  repositoryTarget,
  type RepositoryTarget,
  restGet,
  stillTarget,
  targetRequest
} from './repository-reads'
import type { RepositoryIdentity } from './repository-rest'
import { onTrackingChanged } from './repository-tracking'

/**
 * A page's listing of one repository's recent runs, in memory only: which runs and attempts it
 * listed, never what they say. One per page (renderer), the latest replacing any earlier one.
 */
export type Listing = {
  id: number
  owner: number
  /** The page's own number for the request that started it: what the page closes it by. */
  request: number
  /** The GitHub feature run it began in, once it begins: none outlives GitHub being turned off. */
  run: string | null
  /** The account and repository asked for, as the renderer named them. */
  asked: { account: GitHubAccount; repository: string }
  /** The account's tracking revision as the request arrived. */
  ticket: number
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

// A repository whose tracking changes (a stop, a restore) is listed afresh, if ever: nothing of it
// is kept, whatever its listing was doing.
onTrackingChanged(async (account, repository) => {
  for (const [owner, listing] of listings)
    if (
      listing.asked.account.host === account.host &&
      listing.asked.account.login === account.login &&
      listing.asked.repository.toLowerCase() === repository.toLowerCase()
    )
      listings.delete(owner)
})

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
  const runs = pageListed(listing, answer, page)
  listing.identity = identity.identity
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

/** The page's numbers for its requests: positive, and small enough to stay exact. */
const pageRequest = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/**
 * Reserves the page's listing for an open as the request arrives, before anything waits (Settings
 * read included): it replaces any earlier one of the page at once, takes the account's tracking
 * ticket, and the page's close by `request` ends it even before it begins. Null for a request that
 * isn't one. Nothing is read or started.
 */
export function reserveActionsRuns(
  owner: number,
  target: unknown,
  request: unknown
): Listing | null {
  const asked = targetRequest(target)
  if (asked === null || !pageRequest(request)) return null
  const listing: Listing = {
    id: ++issued,
    owner,
    request,
    run: null,
    asked,
    ticket: readTicket(asked.account),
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
  return listing
}

/** Forgets a reserved listing that never began (GitHub off, say), unless a newer one replaced it. */
export function releaseActionsRuns(listing: Listing): void {
  drop(listing)
}

/**
 * Begins the reserved listing and reads its first page, for GitHub's run now: nothing when the page
 * closed it or a newer one replaced it meanwhile. Main decides whether the repository is read.
 */
export async function openActionsRuns(listing: Listing): Promise<ActionsListing> {
  if (listings.get(listing.owner) !== listing || listing.run !== null) return CHANGED
  listing.run = featureRun()
  const { asked, ticket } = listing
  return step(listing, async (): Promise<ActionsListing> => {
    const target = await repositoryTarget(asked.account, asked.repository, ticket)
    featureBoundary()
    if (!current(listing)) return CHANGED
    if ('refused' in target)
      return target.refused === 'changed' ? CHANGED : { status: 'refused', reason: target.refused }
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

/** Reads the listing's next page, while pageListed finds there may be one. */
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

/** Forgets the listing the page's `request` started, begun or not, unless a newer one replaced it. */
export function closeActionsRuns(owner: number, request: unknown): void {
  const listing = listings.get(owner)
  if (listing !== undefined && pageRequest(request) && listing.request === request)
    listings.delete(owner)
}
