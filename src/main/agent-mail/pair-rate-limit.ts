const WINDOW_MS = 10 * 60 * 1000
const LIMIT = 30

/** Counts messages from one peer to another, so two peers answering each other can't loop forever. */
export class PairRateLimit {
  readonly #sent = new Map<string, number[]>()

  /** Records a message and says whether it is within the limit. */
  allow(from: string, to: string, now: number): boolean {
    // Names are never reused, so a pair that went quiet would otherwise stay for good.
    for (const [pair, sent] of this.#sent)
      if (sent.every((at) => now - at >= WINDOW_MS)) this.#sent.delete(pair)
    const key = JSON.stringify([from, to])
    const recent = (this.#sent.get(key) ?? []).filter((at) => now - at < WINDOW_MS)
    if (recent.length >= LIMIT) {
      this.#sent.set(key, recent)
      return false
    }
    recent.push(now)
    this.#sent.set(key, recent)
    return true
  }
}
