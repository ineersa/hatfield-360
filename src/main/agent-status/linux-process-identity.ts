import { execFile } from 'node:child_process'
import { open, readFile, readlink, stat, type FileHandle } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { descendantsOf, processEntriesInListing } from '../terminal/process-tree'

export type OwnerIdentity = { pid: number; pidNamespace: string; startTicks: string }

export class ProcessEnded extends Error {
  readonly code = 'ESRCH'
}
const ps = promisify(execFile)
const candidateLimit = 128

export async function observeProcess(handle: FileHandle) {
  const buffer = Buffer.alloc(4096)
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
  const text = buffer.toString('utf8', 0, bytesRead)
  const delimiter = text.lastIndexOf(') ')
  const [state, parent, , session, tty, ...fields] = text
    .slice(delimiter + 2)
    .trim()
    .split(/\s+/)
  const startTicks = fields[14]
  if (
    delimiter < 0 ||
    !state ||
    !parent ||
    !session ||
    !tty ||
    !startTicks ||
    bytesRead === buffer.length
  )
    throw new Error('Invalid process observation')
  return {
    alive: !['Z', 'X', 'x'].includes(state),
    parent: Number(parent),
    session: Number(session),
    tty,
    startTicks
  }
}

export async function pinProcess(pid: number) {
  const handle = await open(`/proc/${pid}/stat`, 'r')
  try {
    const observation = await observeProcess(handle)
    if (!observation.alive) throw new ProcessEnded()
    return { handle, pid, ...observation }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export type PinnedProcess = Awaited<ReturnType<typeof pinProcess>>

async function identityMatches(pid: number, identity: OwnerIdentity) {
  const status = await readFile(`/proc/${pid}/status`, 'utf8')
  const localPid = /^NSpid:\s*([^\n]+)/m.exec(status)?.[1]?.trim().split(/\s+/).at(-1)
  if (localPid !== String(identity.pid)) return false
  const namespace = await stat(`/proc/${pid}/ns/pid`, { bigint: true })
  return namespace.ino.toString() === identity.pidNamespace
}

async function observedCwd(pid: number): Promise<string | null> {
  try {
    const link = `/proc/${pid}/cwd`
    const path = await readlink(link)
    if (!isAbsolute(path) || path.endsWith(' (deleted)')) return null
    const [owner, host] = await Promise.all([
      stat(link, { bigint: true }),
      stat(path, { bigint: true })
    ])
    return owner.dev === host.dev && owner.ino === host.ino ? path : null
  } catch {
    return null
  }
}

async function remainsBelow(pid: number, root: PinnedProcess, signal: AbortSignal) {
  for (let depth = 0; depth < candidateLimit && pid > 1 && !signal.aborted; depth++) {
    if (pid === root.pid) return true
    const next = await pinProcess(pid)
    await next.handle.close()
    pid = next.parent
  }
  return false
}

export async function findOwner(root: PinnedProcess, identity: OwnerIdentity, signal: AbortSignal) {
  const { stdout } = await ps('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], {
    signal,
    timeout: 1000,
    maxBuffer: 256 * 1024
  })
  const candidates = descendantsOf(processEntriesInListing(stdout), root.pid)
  if (candidates.length > candidateLimit) return undefined
  let match: (PinnedProcess & { cwd: string | null }) | undefined
  let keep = false
  try {
    for (const pid of candidates) {
      signal.throwIfAborted()
      const candidate = await pinProcess(pid).catch(() => undefined)
      if (!candidate) continue
      try {
        if (
          candidate.startTicks !== identity.startTicks ||
          candidate.tty !== root.tty ||
          !(await identityMatches(pid, identity))
        )
          continue
        if (match) return undefined
        match = { ...candidate, cwd: null }
      } catch {
        return undefined
      } finally {
        if (match?.handle !== candidate.handle) await candidate.handle.close()
      }
    }
    if (!match || !(await remainsBelow(match.pid, root, signal))) return undefined
    match.cwd = await observedCwd(match.pid)
    const [owner, shell] = await Promise.all([
      observeProcess(match.handle),
      observeProcess(root.handle)
    ])
    if (
      !owner.alive ||
      !shell.alive ||
      owner.tty !== root.tty ||
      shell.tty !== root.tty ||
      owner.startTicks !== match.startTicks ||
      shell.startTicks !== root.startTicks ||
      signal.aborted
    )
      return undefined
    keep = true
    return match
  } finally {
    if (!keep) await match?.handle.close()
  }
}

export type PinnedState = 'alive' | 'exited' | 'unknown'

/** Only positive disappearance counts as gone; every other read failure stays ambiguous. */
export const isGoneProcessError = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ESRCH')

/** Whether a pinned process identity is still the same live process; unknown is never “gone”. */
export async function observePinned(process: PinnedProcess): Promise<PinnedState> {
  try {
    const observation = await observeProcess(process.handle)
    if (observation.startTicks !== process.startTicks) return 'unknown'
    return observation.alive ? 'alive' : 'exited'
  } catch (error) {
    return isGoneProcessError(error) ? 'exited' : 'unknown'
  }
}

export async function closePinned(processes: readonly PinnedProcess[]): Promise<void> {
  await Promise.allSettled(processes.map((process) => process.handle.close()))
}

/**
 * Pins descendants of `root` found by ancestry or by a tracked session, so a late child that is
 * reparented when its parent exits is still found. Undefined means the tree could not be covered.
 */
export async function pinDescendants(
  root: PinnedProcess,
  known: readonly PinnedProcess[],
  signal?: AbortSignal
): Promise<PinnedProcess[] | undefined> {
  const rootState = await observePinned(root)
  if (rootState === 'unknown') return undefined
  const sessions = new Set<number>()
  if (root.session > 0) sessions.add(root.session)
  for (const process of known) if (process.session > 0) sessions.add(process.session)
  for (const session of sessions) {
    const leader = session === root.pid ? root : known.find((process) => process.pid === session)
    if (!leader || (await observePinned(leader)) === 'unknown') return undefined
  }
  const knownKeys = new Set(known.map((process) => `${process.pid}:${process.startTicks}`))
  knownKeys.add(`${root.pid}:${root.startTicks}`)
  let stdout: string
  try {
    const options = {
      ...(signal === undefined ? {} : { signal }),
      timeout: 1000,
      maxBuffer: 256 * 1024
    }
    ;({ stdout } = await ps('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'sid='], options))
  } catch {
    return undefined
  }
  if (signal?.aborted) return undefined
  const entries = processEntriesInListing(stdout)
  const below = new Set(descendantsOf(entries, root.pid))
  const candidates = entries.filter(
    (entry) =>
      entry.pid !== root.pid &&
      (below.has(entry.pid) || (entry.session !== null && sessions.has(entry.session)))
  )
  if (candidates.length > candidateLimit) return undefined
  const pinned: PinnedProcess[] = []
  try {
    for (const entry of candidates) {
      if (signal?.aborted) {
        await closePinned(pinned)
        return undefined
      }
      let candidate: PinnedProcess
      try {
        candidate = await pinProcess(entry.pid)
      } catch (error) {
        if (isGoneProcessError(error)) continue
        await closePinned(pinned)
        return undefined
      }
      try {
        if (knownKeys.has(`${candidate.pid}:${candidate.startTicks}`)) {
          await candidate.handle.close()
          continue
        }
        const state = await observePinned(candidate)
        if (state === 'exited') {
          await candidate.handle.close()
          continue
        }
        if (state !== 'alive') throw new Error('Candidate identity unknown')
        const belongs =
          (candidate.session > 0 && sessions.has(candidate.session)) ||
          (await remainsBelow(candidate.pid, root, signal ?? new AbortController().signal))
        if (!belongs) throw new Error('Candidate is no longer below the root')
        if ((await observePinned(candidate)) !== 'alive')
          throw new Error('Candidate identity changed')
        pinned.push(candidate)
      } catch (error) {
        await candidate.handle.close()
        throw error
      }
    }
    if ((await observePinned(root)) === 'unknown') throw new Error('Root identity unknown')
    return pinned
  } catch {
    await closePinned(pinned)
    return undefined
  }
}
