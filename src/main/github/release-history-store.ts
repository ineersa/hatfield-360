import { homedir } from 'node:os'
import type { GitHubAccount } from '../../shared/github-attention-api'
import type {
  PublishedRelease,
  ReleaseNotesAnswer,
  ReleasesListing
} from '../../shared/release-history-api'
import { type GhRun, runGh } from '../git/review'
import { featureBoundary, featureRun } from '../settings/feature-context'
import {
  listingAfter,
  NOTES_QUERY,
  type ReleaseListing,
  type ReleaseRefusal,
  releaseNotes,
  RELEASES_QUERY,
  releasesPage
} from './release-history'
import {
  type ReadRefusal,
  readTicket,
  repositoryTarget,
  type RepositoryTarget,
  stillTarget,
  targetRequest
} from './repository-reads'
import { positive, restProblem } from './repository-rest'
import { onTrackingChanged } from './repository-tracking'

/**
 * A page's listing of one repository's published releases, in memory only: which releases it
 * listed and where GitHub's paging goes on, never their notes. One per page (renderer), the
 * latest replacing any earlier one.
 */
type Listing = {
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
  /** What was read so far, its cursor kept here only; null before the first page. */
  read: ReleaseListing | null
  /** The releases listed, by ID: the only ones whose notes are read, by the tag listed. */
  listed: Map<number, PublishedRelease>
  /** A page is being read. */
  paging: boolean
  /** Releases whose notes are being read. */
  reading: Set<number>
}

const listings = new Map<number, Listing>()
let issued = 0

/** Forgets every listing: GitHub turned off. */
export function forgetReleaseListings(): void {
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
export function forgetPageReleases(owner: number): void {
  listings.delete(owner)
}

const current = (listing: Listing): boolean =>
  listings.get(listing.owner) === listing && listing.run === featureRun()

/** Drops the listing unless a newer one replaced it. */
function drop(listing: Listing): void {
  if (listings.get(listing.owner) === listing) listings.delete(listing.owner)
}

const CHANGED = { status: 'problem', problem: 'changed' } as const

type Ended = { status: 'refused'; reason: ReadRefusal } | typeof CHANGED

/**
 * Between gh calls: still the page's latest listing of this GitHub run, for the target confirmed
 * again now. Null to go on; otherwise the answer to give instead, and nothing more is asked.
 */
async function recheck(listing: Listing, target: RepositoryTarget): Promise<Ended | null> {
  featureBoundary()
  if (!current(listing)) return CHANGED
  const still = await stillTarget(target)
  featureBoundary()
  if (!current(listing) || still === 'changed') return CHANGED
  return still === null ? null : { status: 'refused', reason: still }
}

/** What an answer GitHub gave that isn't read makes of the listing, in fixed kinds. */
const REFUSED: Record<
  ReleaseRefusal,
  Extract<ReleasesListing, { status: 'refused' | 'problem' }>
> = {
  // gh answers as another login than it confirmed a moment ago: the account changed meanwhile.
  account: CHANGED,
  inaccessible: { status: 'problem', problem: 'cannot-read' },
  moved: { status: 'problem', problem: 'moved' },
  archived: { status: 'refused', reason: 'archived' },
  changed: { status: 'problem', problem: 'release-changed' },
  'unknown-form': { status: 'problem', problem: 'unknown-form' }
}

/**
 * Why gh's run failed: a repository GitHub doesn't show the account comes with its answer (gh
 * exits 1 on GitHub's errors), anything else by gh's own failure.
 */
const failure = (run: GhRun, answer: object): Extract<ReleasesListing, { status: 'problem' }> => ({
  status: 'problem',
  problem:
    'refused' in answer && answer.refused === 'inaccessible' ? 'cannot-read' : restProblem(run)
})

const failed = (run: GhRun): boolean => run.timedOut || run.exitCode !== 0

/** One GraphQL read of the target's repository: `query` with its owner, name and `variables`. */
function graphql(
  target: RepositoryTarget,
  query: string,
  variables: Record<string, string>
): Promise<GhRun> {
  const [owner = '', name = ''] = target.repository.split('/')
  return runGh(target.gh, homedir(), [
    'api',
    'graphql',
    '--hostname',
    target.account.host,
    '-f',
    `query=${query}`,
    // -f passes text as is; -F would read a value starting with @ as a file.
    ...Object.entries({ owner, name, ...variables }).flatMap(([key, value]) => [
      '-f',
      `${key}=${value}`
    ])
  ])
}

/** Reads the listing's next page: where the last one left off, for the repository first read. */
async function readPage(listing: Listing, target: RepositoryTarget): Promise<ReleasesListing> {
  const cursor = listing.read?.cursor ?? null
  const run = await graphql(target, RELEASES_QUERY, cursor === null ? {} : { after: cursor })
  const after = await recheck(listing, target)
  if (after !== null) return after
  const page = releasesPage(run.stdout, {
    account: target.account,
    repository: target.repository,
    repositoryId: listing.read?.repositoryId ?? null
  })
  if (failed(run)) return failure(run, page)
  if ('refused' in page) return REFUSED[page.refused]
  const read = listingAfter(listing.read, page)
  if (read === 'changed') return REFUSED.changed
  listing.read = read
  const { history } = read
  listing.listed = new Map(history.releases.map((release) => [release.id, release]))
  return {
    status: 'ready',
    listing: listing.id,
    history,
    readAt: new Date().toISOString()
  }
}

/** Ends the listing on any answer but one: nothing earlier is shown as current after a failure. */
async function settled<T extends { status: string }>(listing: Listing, work: () => Promise<T>) {
  try {
    const answer = await work()
    if (!['ready', 'busy', 'not-listed'].includes(answer.status)) drop(listing)
    return answer
  } catch (error) {
    drop(listing)
    throw error
  }
}

/** Reads a page, nothing while another page of the listing is read. */
async function paged(
  listing: Listing,
  work: () => Promise<ReleasesListing>
): Promise<ReleasesListing> {
  if (listing.paging) return { status: 'busy' }
  listing.paging = true
  try {
    return await settled(listing, work)
  } finally {
    listing.paging = false
  }
}

/** The page's numbers for its requests: positive, and small enough to stay exact. */
const pageRequest = positive

/**
 * Reserves the page's listing as the request arrives, before anything waits (Settings read
 * included): it replaces any earlier one of the page at once, takes the account's tracking ticket,
 * and the page's close by `request` ends it even before it begins. Null for a request that isn't
 * one. Nothing is read or started.
 */
export function reserveReleaseHistory(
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
    read: null,
    listed: new Map(),
    paging: false,
    reading: new Set()
  }
  listings.set(owner, listing)
  return listing
}

/** Forgets a reserved listing that never began (GitHub off, say), unless a newer one replaced it. */
export function unreserveReleaseHistory(listing: Listing): void {
  drop(listing)
}

/**
 * Begins the reserved listing and reads its first page, for GitHub's run now: nothing when the page
 * closed it or a newer one replaced it meanwhile. Main decides whether the repository is read.
 */
export async function openReleaseHistory(listing: Listing): Promise<ReleasesListing> {
  if (listings.get(listing.owner) !== listing || listing.run !== null) return CHANGED
  listing.run = featureRun()
  const { asked, ticket } = listing
  return paged(listing, async (): Promise<ReleasesListing> => {
    const target = await repositoryTarget(asked.account, asked.repository, ticket)
    featureBoundary()
    if (!current(listing)) return CHANGED
    if ('refused' in target)
      return target.refused === 'changed' ? CHANGED : { status: 'refused', reason: target.refused }
    listing.target = target
    return readPage(listing, target)
  })
}

/** The listing asked for, if it is the page's latest and has read a page; null otherwise. */
function latest(owner: number, request: unknown): Listing | null {
  const listing = listings.get(owner)
  return listing !== undefined &&
    listing.id === request &&
    current(listing) &&
    listing.target !== null &&
    listing.read !== null
    ? listing
    : null
}

/** Reads the listing's next page, while GitHub's paging goes on and the page limit isn't reached. */
export async function moreReleaseHistory(
  owner: number,
  request: unknown
): Promise<ReleasesListing> {
  const listing = latest(owner, request)
  if (listing === null) return CHANGED
  const { target, read } = listing
  if (target === null || read === null || read.cursor === null)
    throw new Error('No more releases to read.')
  return paged(listing, async () => (await recheck(listing, target)) ?? readPage(listing, target))
}

/**
 * Reads the notes of a release the listing shows, by the tag main listed for its ID: never a
 * release, tag or link the renderer names. They are passed on, never kept.
 */
export async function readReleaseNotes(
  owner: number,
  request: unknown,
  release: unknown
): Promise<ReleaseNotesAnswer> {
  const listing = latest(owner, request)
  if (listing === null) return CHANGED
  const listed = positive(release) ? listing.listed.get(release) : undefined
  if (listed === undefined) return { status: 'not-listed' }
  const { target, read } = listing
  if (target === null || read === null) return CHANGED
  if (listing.reading.has(listed.id)) return { status: 'busy' }
  listing.reading.add(listed.id)
  try {
    return await settled(listing, async (): Promise<ReleaseNotesAnswer> => {
      const before = await recheck(listing, target)
      if (before !== null) return before
      const run = await graphql(target, NOTES_QUERY, { tag: listed.tag })
      const after = await recheck(listing, target)
      if (after !== null) return after
      const answer = releaseNotes(
        run.stdout,
        { account: target.account, repository: target.repository, repositoryId: read.repositoryId },
        listed
      )
      if (failed(run)) return failure(run, answer)
      if ('refused' in answer) return REFUSED[answer.refused]
      return { status: 'ready', release: listed.id, ...answer }
    })
  } finally {
    listing.reading.delete(listed.id)
  }
}

/** Forgets the listing the page's `request` started, begun or not, unless a newer one replaced it. */
export function closeReleaseHistory(owner: number, request: unknown): void {
  const listing = listings.get(owner)
  if (listing !== undefined && pageRequest(request) && listing.request === request)
    listings.delete(owner)
}
