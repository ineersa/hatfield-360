import type { WebContents } from 'electron'
import { RELEASE_HISTORY_CHANNELS } from '../../shared/release-history-api'
import {
  closeReleaseHistory,
  forgetPageReleases,
  forgetReleaseListings,
  moreReleaseHistory,
  openReleaseHistory,
  readReleaseNotes,
  reserveReleaseHistory,
  unreserveReleaseHistory
} from '../github/release-history-store'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import { handleTrusted } from './trusted-ipc'

const FAILED = 'The repository’s releases couldn’t be read.'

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
    sender.once('destroyed', () => forgetPageReleases(id))
  }
  return sender.id
}

export function registerReleaseHistoryIpc(): void {
  onFeatureOff('github', forgetReleaseListings)
  handleTrusted(RELEASE_HISTORY_CHANNELS.open, ({ sender }, target, request) => {
    // Reserved as it arrives, before Settings are read: the page's close or next open meanwhile
    // ends it before it begins.
    const listing = reserveReleaseHistory(ownerOf(sender), target, request)
    if (listing === null) return Promise.reject(new Error(FAILED))
    return fixedFailure(() => openReleaseHistory(listing)).catch((error: unknown) => {
      unreserveReleaseHistory(listing)
      throw error
    })
  })
  handleTrusted(RELEASE_HISTORY_CHANNELS.more, ({ sender }, listing) =>
    fixedFailure(() => moreReleaseHistory(ownerOf(sender), listing))
  )
  handleTrusted(RELEASE_HISTORY_CHANNELS.notes, ({ sender }, listing, release) =>
    fixedFailure(() => readReleaseNotes(ownerOf(sender), listing, release))
  )
  // Forgetting stays open with GitHub off: it only ever drops what was listed.
  handleTrusted(RELEASE_HISTORY_CHANNELS.close, ({ sender }, listing) => {
    closeReleaseHistory(sender.id, listing)
  })
}
