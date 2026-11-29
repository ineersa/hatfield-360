import type { WorkerRecord } from './worker-host'

const KEPT_PER_LEAD = 20

/** Closed workers by lead session, most recent first, saved whenever they change. */
export class ClosedWorkers {
  #records: WorkerRecord[] = []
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

  of(lead: string): WorkerRecord[] {
    return this.#records.filter((record) => record.lead === lead)
  }

  find(lead: string, name: string): WorkerRecord | undefined {
    return this.#records.find((record) => record.lead === lead && record.name === name)
  }

  /** The closed workers with this conversation ID; a provider's IDs can repeat across folders. */
  ofConversation(provider: string, sessionId: string): WorkerRecord[] {
    return this.#records.filter(
      (record) => record.provider === provider && record.sessionId === sessionId
    )
  }

  add(record: WorkerRecord): void {
    const others = this.#records.filter((entry) => entry.name !== record.name)
    const kept = others.filter((entry) => entry.lead === record.lead).slice(0, KEPT_PER_LEAD - 1)
    this.#records = [
      record,
      ...others.filter((entry) => entry.lead !== record.lead || kept.includes(entry))
    ]
    this.#persist()
  }

  remove(record: WorkerRecord): void {
    this.#records = this.#records.filter((entry) => entry !== record)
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
