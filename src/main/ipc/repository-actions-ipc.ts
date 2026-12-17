import type { WebContents } from 'electron'
import { REPOSITORY_ACTIONS_CHANNELS } from '../../shared/repository-actions-api'
import {
  closeActionsRuns,
  forgetActionsListings,
  forgetPageListing,
  moreActionsRuns,
  openActionsRuns,
  readActionsJobs
} from '../github/actions-store'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import { handleTrusted } from './trusted-ipc'

const FAILED = 'The repository’s Actions runs couldn’t be read.'

/** Refused while GitHub is off; a failure in fixed words, as its own could quote what was read. */
const fixedFailure = <T>(work: () => Promise<T>): Promise<T> =>
  whileFeatureOn('github', () =>
    work().catch(() => {
      throw new Error(FAILED)
    })
  )

const watched = new WeakSet<WebContents>()

/** The page's id, its listing forgotten once the page is gone. */
function ownerOf(sender: WebContents): number {
  if (!watched.has(sender)) {
    watched.add(sender)
    const { id } = sender
    sender.once('destroyed', () => forgetPageListing(id))
  }
  return sender.id
}

export function registerRepositoryActionsIpc(): void {
  onFeatureOff('github', forgetActionsListings)
  handleTrusted(REPOSITORY_ACTIONS_CHANNELS.open, ({ sender }, target) =>
    fixedFailure(() => openActionsRuns(ownerOf(sender), target))
  )
  handleTrusted(REPOSITORY_ACTIONS_CHANNELS.more, ({ sender }, listing) =>
    fixedFailure(() => moreActionsRuns(ownerOf(sender), listing))
  )
  handleTrusted(REPOSITORY_ACTIONS_CHANNELS.jobs, ({ sender }, listing, run, attempt) =>
    fixedFailure(() => readActionsJobs(ownerOf(sender), listing, run, attempt))
  )
  // Forgetting stays open with GitHub off: it only ever drops what was listed.
  handleTrusted(REPOSITORY_ACTIONS_CHANNELS.close, ({ sender }, listing) => {
    closeActionsRuns(sender.id, listing)
  })
}
