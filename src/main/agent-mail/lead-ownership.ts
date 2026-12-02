export type LeadLaunch = { launchId: string; conversation: string | undefined }

/** A reported conversation identifies continuity only after the app establishes its owning launch. */
export class LeadOwnership {
  #owners = new Map<string, string>()

  conversation(caller: string): string | undefined {
    return [...this.#owners].find(([, owner]) => owner === caller)?.[0]
  }

  owner(conversation: string, live: LeadLaunch[]): string | undefined {
    const current = this.#owners.get(conversation)
    if (live.some((launch) => launch.launchId === current)) return current
    const claimants = live.filter((launch) => launch.conversation === conversation)
    if (claimants.length !== 1) return undefined
    const launch = claimants[0]
    if (!launch) return undefined
    this.#owners.set(conversation, launch.launchId)
    return launch.launchId
  }

  claim(conversation: string, caller: string, live: LeadLaunch[]): boolean {
    return this.owner(conversation, live) === caller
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
