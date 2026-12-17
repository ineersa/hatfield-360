import type { IncomingOverview } from './github-attention-api'

/**
 * Whether a tracked repository's issues are read, as far as known: from discovery's list, else from
 * its own read. Unknown until one says so (typed and not read yet, or its read failed): never on.
 */
export function issuesState(
  incoming: IncomingOverview,
  repository: string
): 'on' | 'off' | 'archived' | 'unknown' {
  const key = repository.toLowerCase()
  const owned = incoming.owned.find((each) => each.repository.toLowerCase() === key)
  const read = incoming.repositories.find((each) => each.repository.toLowerCase() === key)
  if (owned?.archived === true || read?.excluded === 'archived') return 'archived'
  if (owned?.issuesEnabled === false || read?.excluded === 'issues-off') return 'off'
  if (owned !== undefined || (read !== undefined && read.readAt !== null)) return 'on'
  return 'unknown'
}

/** Whether the user stopped tracking the repository for the account. */
export const stoppedIn = (incoming: IncomingOverview, repository: string): boolean =>
  incoming.stopped.some((each) => each.toLowerCase() === repository.toLowerCase())

/**
 * The repositories an account tracks, as main read them, each once: those it owns that discovery
 * found (or, stopping short, whose earlier read is kept) and that weren't stopped, then those
 * tracked besides. The one list issues, health,
 * security and releases are read for (archived ones are listed, though nothing of them is read).
 */
export function trackedIn(
  incoming: IncomingOverview
): { repository: string; reason: 'owned' | 'tracked' }[] {
  const listed = new Map<string, { repository: string; reason: 'owned' | 'tracked' }>()
  for (const each of incoming.owned)
    if (!stoppedIn(incoming, each.repository) && !listed.has(each.repository.toLowerCase()))
      listed.set(each.repository.toLowerCase(), { repository: each.repository, reason: 'owned' })
  for (const each of incoming.repositories)
    if (each.owned && !listed.has(each.repository.toLowerCase()))
      listed.set(each.repository.toLowerCase(), { repository: each.repository, reason: 'owned' })
  for (const each of incoming.repositories)
    if (each.tracked && !listed.has(each.repository.toLowerCase()))
      listed.set(each.repository.toLowerCase(), { repository: each.repository, reason: 'tracked' })
  return [...listed.values()]
}
