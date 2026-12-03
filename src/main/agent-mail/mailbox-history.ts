import { MAILBOX_LIMIT, type MailboxDelivery, type MailboxEntry } from '../../shared/mailbox-api'

/** Each peer's mail for the app's run, by peer name, bounded per peer; a closed agent's stays readable. */
export class MailboxHistory {
  readonly #logs = new Map<string, MailboxEntry[]>()
  readonly #listeners = new Set<(name: string) => void>()

  add(owner: string, entry: MailboxEntry): void {
    const log = this.#logs.get(owner) ?? []
    log.push(entry)
    if (log.length > MAILBOX_LIMIT) log.splice(0, log.length - MAILBOX_LIMIT)
    this.#logs.set(owner, log)
    this.#changed(owner)
  }

  /** Records how a message in `owner`'s mailbox ended up, if it is still there. */
  settle(owner: string, id: string, delivery: MailboxDelivery): void {
    const entry = this.#logs.get(owner)?.findLast((each) => each.id === id)
    if (!entry) return
    entry.delivery = delivery
    this.#changed(owner)
  }

  of(owner: string): MailboxEntry[] {
    return (this.#logs.get(owner) ?? []).map((entry) => ({ ...entry }))
  }

  subscribe(listener: (name: string) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #changed(owner: string): void {
    for (const listener of this.#listeners) listener(owner)
  }
}
