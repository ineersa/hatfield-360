import type { WorkerRecord } from './worker-host'

const KEPT_PER_LEAD = 20

/** Durable worker relations; only unattached records are offered as closed workers. */
export class ClosedWorkers {
  #records: WorkerRecord[] = []
  #active = new Set<string>()
  #saving: Promise<void> = Promise.resolve()
  readonly #save: (records: WorkerRecord[]) => Promise<void>

  constructor(save: (records: WorkerRecord[]) => Promise<void>) {
    this.#save = save
  }

  load(records: WorkerRecord[]): void {
    this.#records = [...records]
  }

  names(): string[] {
    return this.#records.map((record) => record.name)
  }

  entries(): WorkerRecord[] {
    return [...this.#records]
  }

  attached(name: string, active: boolean): void {
    if (active) this.#active.add(name)
    else if (this.#active.delete(name)) {
      const record = this.#records.find((entry) => entry.name === name)
      if (record) this.add(record, true)
    }
  }

  of(lead: string): WorkerRecord[] {
    return this.#records.filter((record) => record.lead === lead && !this.#active.has(record.name))
  }

  find(lead: string, name: string): WorkerRecord | undefined {
    return this.of(lead).find((record) => record.name === name)
  }

  /** The closed worker whose conversation this is; a provider's session IDs can repeat across folders. */
  ofConversation(provider: string, sessionId: string, path: string): WorkerRecord | undefined {
    return this.#records.find(
      (record) =>
        record.provider === provider && record.sessionId === sessionId && record.path === path
    )
  }

  /** A lead's pane moved on to another conversation: its closed workers go with it. */
  moveLead(from: string, to: string): void {
    if (!this.#records.some((record) => record.lead === from)) return
    this.#records = this.#records.map((record) =>
      record.lead === from ? { ...record, lead: to } : record
    )
    this.#persist()
  }

  add(record: WorkerRecord, closed = false): void {
    const previous = this.#records.find((entry) => entry.name === record.name)
    if (!closed && previous && JSON.stringify(previous) === JSON.stringify(record)) return
    const others = this.#records.filter((entry) => entry.name !== record.name)
    const kept = others
      .filter((entry) => entry.lead === record.lead && !this.#active.has(entry.name))
      .slice(0, KEPT_PER_LEAD - (this.#active.has(record.name) ? 0 : 1))
    this.#records = [
      record,
      ...others.filter(
        (entry) =>
          entry.lead !== record.lead || this.#active.has(entry.name) || kept.includes(entry)
      )
    ]
    this.#persist()
  }

  /** Resolves once every change so far is saved. */
  saved(): Promise<void> {
    return this.#saving
  }

  #persist(): void {
    const records = [...this.#records]
    this.#saving = this.#saving
      .then(() => this.#save(records))
      .catch((error: unknown) => console.error('Saving closed workers failed:', error))
  }
}
