import type { GitHubAccount, OwnedRepository } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { githubText, safeRepository } from './github-text'

/**
 * Which repositories an account's GitHub view reads, as the user chose on this machine: owned ones
 * are tracked as discovery finds them, `tracked` adds others, and `stopped` opts out of either, for
 * good, until restored. Stopped wins over both.
 */
export type Tracking = { tracked: string[]; stopped: string[] }

export const NO_TRACKING: Tracking = { tracked: [], stopped: [] }

/** At most this many repositories are tracked per account besides its own. */
export const TRACKED_LIMIT = 50
/** At most this many opt-outs per account: room beyond what discovery and tracking ever list. */
export const STOPPED_LIMIT = 1000

/** `owner/repo` as GitHub could name it: never a dot segment or anything shaped like a credential. */
export const trackableName = (name: unknown): name is string =>
  safeRepository(name) && name.split('/').every((part) => part !== '.' && part !== '..')

const lower = (name: string): string => name.toLowerCase()

const has = (names: readonly string[], name: string): boolean =>
  names.some((each) => lower(each) === lower(name))

/** A saved list as written: trackable names, each once, at most `limit`; null otherwise. */
function namesOf(value: unknown, limit: number): string[] | null {
  if (!Array.isArray(value) || value.length > limit || !value.every(trackableName)) return null
  const keys = value.map(lower)
  return keys.some((key, index) => keys.indexOf(key) !== index) ? null : value
}

/** A repository the GitHub view pinned, before tracking, with the workflow field it was given. */
type Pin = { repository: string; field: string | null }

const text = (value: unknown): value is string => typeof value === 'string'

/** Whether the GitHub view kept a pin: a name GitHub could have, a field exactly named or none. */
const pinKept = (repository: unknown, field: unknown): boolean =>
  safeRepository(repository) &&
  (field === null ||
    (text(field) &&
      field.trim() === field &&
      field !== '' &&
      field.length <= 256 &&
      githubText(field) === field))

/**
 * Pins as the GitHub view saved them before tracking, the damaged ones dropped as it dropped them:
 * read only to retire them, once, into tracking here and into Tasks' projects there.
 */
export function pinsOf(value: unknown): Pin[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((each) => {
    if (!isPlainObject(each)) return []
    const { repository, field } = each
    return text(repository) && pinKept(repository, field ?? null)
      ? [{ repository, field: text(field) ? field : null }]
      : []
  })
}

/**
 * An account entry's tracking as saved; null when it isn't as this app writes it, so nothing of it
 * is taken for an opt-out it isn't, or dropped. An entry from before tracking keeps its pins as
 * tracked repositories (their workflow fields went to Tasks); with `tracked` saved, pins are
 * history and never read again.
 */
export function trackingOf(entry: Record<string, unknown>): Tracking | null {
  if ('tracked' in entry || 'stopped' in entry) {
    const tracked = namesOf(entry['tracked'], TRACKED_LIMIT)
    const stopped = namesOf(entry['stopped'], STOPPED_LIMIT)
    return tracked === null || stopped === null ? null : { tracked, stopped }
  }
  const pins = entry['pins']
  if (pins === undefined) return NO_TRACKING
  // Pins not in the form the GitHub view wrote could hide one: nothing is guessed of them.
  if (
    !Array.isArray(pins) ||
    !pins.every((pin) => isPlainObject(pin) && typeof pin['repository'] === 'string')
  )
    return null
  const tracked: string[] = []
  // A pin the GitHub view didn't keep is dropped on its own, as it always was.
  for (const { repository } of pinsOf(pins))
    if (trackableName(repository) && !has(tracked, repository)) tracked.push(repository)
  return tracked.length > TRACKED_LIMIT ? null : { tracked, stopped: [] }
}

/** Why a repository is read for the account. */
export type TrackedReason = 'owned' | 'tracked'

/**
 * The repositories the account reads now, each once: those discovery found it owns, then those it
 * tracks besides, without any it stopped.
 */
export function trackedRepositories(
  owned: readonly Pick<OwnedRepository, 'repository'>[],
  tracking: Tracking
): { repository: string; reason: TrackedReason }[] {
  const listed: { repository: string; reason: TrackedReason }[] = []
  for (const each of owned)
    if (
      !has(tracking.stopped, each.repository) &&
      !has(
        listed.map((e) => e.repository),
        each.repository
      )
    )
      listed.push({ repository: each.repository, reason: 'owned' })
  for (const repository of tracking.tracked)
    if (
      !has(tracking.stopped, repository) &&
      !has(
        listed.map((e) => e.repository),
        repository
      )
    )
      listed.push({ repository, reason: 'tracked' })
  return listed
}

export const isStopped = (tracking: Tracking, repository: string): boolean =>
  has(tracking.stopped, repository)

/** A change the user asked for: Track (a typed name), Stop tracking, or Restore. */
export type TrackingChange = 'track' | 'stop' | 'restore'

/**
 * The tracking after `change` of `repository`, or why not, in the app's words. Stop takes only a
 * repository read now; Restore only one stopped; Track only one neither read nor stopped. Restoring
 * an owned one takes no tracked slot.
 */
export function changedTracking(
  tracking: Tracking,
  owned: readonly Pick<OwnedRepository, 'repository'>[],
  repository: string,
  change: TrackingChange
): Tracking | { refused: string } {
  const read = trackedRepositories(owned, tracking)
  const isOwned = owned.some((each) => lower(each.repository) === lower(repository))
  const without = (names: readonly string[]): string[] =>
    names.filter((each) => lower(each) !== lower(repository))
  if (change === 'stop') {
    if (
      !has(
        read.map((each) => each.repository),
        repository
      )
    )
      return { refused: 'It isn’t tracked now.' }
    if (tracking.stopped.length >= STOPPED_LIMIT)
      return {
        refused: `At most ${STOPPED_LIMIT} repositories can be stopped: restore one first.`
      }
    return { tracked: without(tracking.tracked), stopped: [...tracking.stopped, repository] }
  }
  if (change === 'restore' && !isStopped(tracking, repository))
    return { refused: 'It isn’t stopped now.' }
  if (change === 'track') {
    if (isStopped(tracking, repository))
      return { refused: 'Tracking was stopped for it: restore it under Stopped.' }
    if (
      has(
        read.map((each) => each.repository),
        repository
      )
    )
      return { refused: 'It is tracked already.' }
  }
  const stopped = without(tracking.stopped)
  if (isOwned || has(tracking.tracked, repository)) return { tracked: tracking.tracked, stopped }
  if (tracking.tracked.length >= TRACKED_LIMIT)
    return {
      refused: `At most ${TRACKED_LIMIT} repositories you don’t own can be tracked: stop one first.`
    }
  return { tracked: [...tracking.tracked, repository], stopped }
}

/**
 * Each account's tracking changes, counted: a read takes a ticket as it starts, and keeps nothing
 * of a repository whose tracking changed since (stopped, or stopped and restored), whatever its
 * answer says. In memory: a restart starts no read from before it.
 */
const revisions = new Map<string, { revision: number; changed: Map<string, number> }>()

const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

/** The account's tracking revision now, for a read starting. */
export const trackingTicket = (account: GitHubAccount): number =>
  revisions.get(accountKey(account))?.revision ?? 0

/** Whether the repository's tracking changed since `ticket` was taken. */
export const changedSince = (account: GitHubAccount, repository: string, ticket: number): boolean =>
  (revisions.get(accountKey(account))?.changed.get(lower(repository)) ?? 0) > ticket

type Forget = (account: GitHubAccount, repository: string) => Promise<void>

/** What each GitHub cache forgets of a repository whose tracking changes. */
const forgetters: Forget[] = []

/** Registers what a cache forgets of a repository whose tracking changes; once per cache, at its load. */
export function onTrackingChanged(forget: Forget): void {
  forgetters.push(forget)
}

/**
 * Marks the repository's tracking changed for reads under way, and has every cache forget what it
 * read of it, before the change is made: whatever it becomes, nothing read before shows again.
 */
export async function trackingChanged(account: GitHubAccount, repository: string): Promise<void> {
  const key = accountKey(account)
  const entry = revisions.get(key) ?? { revision: 0, changed: new Map<string, number>() }
  entry.revision++
  entry.changed.set(lower(repository), entry.revision)
  revisions.set(key, entry)
  await Promise.all(forgetters.map((forget) => forget(account, repository)))
}
