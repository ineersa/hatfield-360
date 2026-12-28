import { execFile } from 'node:child_process'

export type ProcessEntry = { pid: number; parent: number; session: number | null }

/** The process table rows in a `ps -A -o pid= -o ppid= [-o sid=]` listing. */
export function processEntriesInListing(listing: string): ProcessEntry[] {
  const entries: ProcessEntry[] = []
  for (const line of listing.split('\n')) {
    const fields = line.trim().split(/\s+/)
    const pid = Number(fields[0])
    const parent = Number(fields[1])
    if (!pid || fields[1] === undefined || Number.isNaN(parent)) continue
    const session = fields[2] === undefined ? null : Number(fields[2])
    entries.push({
      pid,
      parent,
      session: session === null || Number.isNaN(session) ? null : session
    })
  }
  return entries
}

/** Every process below `root` in process table rows, children before grandchildren. */
export function descendantsOf(entries: readonly ProcessEntry[], root: number): number[] {
  const children = new Map<number, number[]>()
  for (const { pid, parent } of entries) {
    const siblings = children.get(parent) ?? []
    siblings.push(pid)
    children.set(parent, siblings)
  }
  const found: number[] = []
  const queue = [root]
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const child of children.get(parent) ?? []) {
      if (found.includes(child) || child === root) continue
      found.push(child)
      queue.push(child)
    }
  }
  return found
}

/** Every process below `root` in a `ps -A -o pid= -o ppid=` listing, children before grandchildren. */
export function descendantsInListing(listing: string, root: number): number[] {
  return descendantsOf(processEntriesInListing(listing), root)
}

/**
 * The processes a shell started, directly or not (Unix only). Taken before the shell is hung up:
 * once it exits its children are reparented and can no longer be told apart.
 */
export function descendantPids(root: number): Promise<number[]> {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], (error, stdout) => {
      resolve(error ? [] : descendantsInListing(stdout, root))
    })
  })
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
