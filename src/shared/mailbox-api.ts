/** How a message reached the mailbox's owner: it sent it, received it, got a copy as a lead, or it is the app's. */
type MailboxDirection = 'sent' | 'received' | 'copy' | 'notice'

export type MailboxDelivery =
  | { state: 'delivered' }
  /** Waiting for the recipient to start receiving. */
  | { state: 'queued' }
  | { state: 'returned'; reason: string }

export type MailboxEntry = {
  /** The message's ID, as agents name it in `reply_to`. */
  id: string
  direction: MailboxDirection
  /** The other peer: the recipient of sent mail, otherwise the sender (`hatfield-360` for a notice). */
  peer: string
  /** A copy's recipient; null for anything else. */
  to: string | null
  text: string
  replyTo: string | null
  sentAt: number
  delivery: MailboxDelivery
}

/** The most messages an agent's mailbox keeps; the oldest drop first. */
export const MAILBOX_LIMIT = 500

export const MAILBOX_CHANNELS = {
  read: 'mailbox:read',
  changed: 'mailbox:changed'
} as const

export type MailboxApi = {
  /** A peer's mail since the app started, oldest first; empty for a name with none. */
  readMailbox: (name: string) => Promise<MailboxEntry[]>
  /** Told the name of each peer whose mailbox changed. */
  subscribeMailboxChanges: (callback: (name: string) => void) => () => void
}
