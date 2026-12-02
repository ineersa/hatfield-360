export type LeadLaunch = { launchId: string; conversation: string | undefined; resumed: boolean }

/** A reported conversation identifies continuity only after the app establishes its owning launch. */
export class LeadOwnership {
  #owners = new Map<string, string>()

  conversation(caller: string): string | undefined {
    return [...this.#owners].find(([, owner]) => owner === caller)?.[0]
  }

  owner(conversation: string, live: LeadLaunch[]): string | undefined {
    const current = this.#owners.get(conversation)
    if (live.some((launch) => launch.launchId === current)) return current
    const resumed = live.filter((launch) => launch.conversation === conversation && launch.resumed)
    if (resumed.length !== 1) return undefined
    const launch = resumed[0]
    if (!launch) return undefined
    this.#owners.set(conversation, launch.launchId)
    return launch.launchId
  }

  claim(conversation: string, caller: string, live: LeadLaunch[], hasWorkers: boolean): boolean {
    const owner = this.owner(conversation, live)
    if (owner !== undefined) return owner === caller
    if (this.#owners.has(conversation) || hasWorkers) return false
    this.#owners.set(conversation, caller)
    return true
  }

  move(from: string, to: string, caller: string): boolean {
    if (
      this.#owners.get(from) !== caller ||
      (this.#owners.has(to) && this.#owners.get(to) !== caller)
    )
      return false
    this.#owners.delete(from)
    this.#owners.set(to, caller)
    return true
  }
}
