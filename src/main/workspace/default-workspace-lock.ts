import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile
} from 'node:fs/promises'
import { createConnection, createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isPlainObject } from '../../shared/plain-object'

export type DefaultWorkspaceLock = {
  release: () => Promise<void>
}

type LockRecord = {
  pid: number
  socket?: string
  token?: string
}

const MAX_ACQUIRE_ATTEMPTS = 6
const MAX_UNIX_SOCKET_BYTES = 103

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

function parseLockRecord(text: string): LockRecord | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(data)) return null
  if (typeof data.pid !== 'number' || !Number.isInteger(data.pid) || data.pid <= 0) return null
  const socket = typeof data.socket === 'string' && data.socket !== '' ? data.socket : undefined
  const token = typeof data.token === 'string' && data.token !== '' ? data.token : undefined
  return {
    pid: data.pid,
    ...(socket === undefined ? {} : { socket }),
    ...(token === undefined ? {} : { token })
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !hasCode(error, 'ESRCH')
  }
}

function canConnectSocket(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = createConnection(socketPath)
    let settled = false
    const finish = (alive: boolean): void => {
      if (settled) return
      settled = true
      client.destroy()
      resolve(alive)
    }
    client.once('connect', () => finish(true))
    client.once('error', () => finish(false))
  })
}

async function isLockHolderAlive(record: LockRecord): Promise<boolean> {
  if (!isProcessAlive(record.pid)) return false
  if (record.socket !== undefined) return canConnectSocket(record.socket)
  return true
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
}

async function startLivenessServer(
  socketParent?: string
): Promise<{ server: Server; socketDir: string; socketPath: string }> {
  const parent =
    socketParent ??
    (process.platform === 'darwin' || process.platform === 'linux' ? '/tmp' : tmpdir())
  const socketDir = await mkdtemp(join(await realpath(parent), 'h360-dw-'))
  const socketPath = join(socketDir, 'lock')
  const server = createServer((socket) => {
    socket.on('error', () => undefined)
    socket.end()
  })
  try {
    if (Buffer.byteLength(socketPath) > MAX_UNIX_SOCKET_BYTES) {
      throw new Error('Default workspace lock socket path exceeds 103 bytes')
    }
    await chmod(socketDir, 0o700)
    const listening = once(server, 'listening')
    server.listen(socketPath)
    await listening
    server.on('error', (error) => {
      console.error('Default workspace lock server failed:', error)
    })
    await chmod(socketPath, 0o600)
    server.unref()
    return { server, socketDir, socketPath }
  } catch (error) {
    await closeServer(server)
    await rm(socketDir, { recursive: true, force: true })
    throw error
  }
}

async function readLockFile(lockFile: string): Promise<string | null> {
  try {
    return await readFile(lockFile, 'utf8')
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null
    throw error
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
}

/**
 * Acquires the lock for the default workspace file, returning null when another live instance
 * already holds it. A lock left by a crashed process is treated as stale and replaced.
 */
export async function acquireDefaultWorkspaceLock(
  lockFile: string,
  options?: { socketParent?: string }
): Promise<DefaultWorkspaceLock | null> {
  await mkdir(dirname(lockFile), { recursive: true })
  const { server, socketDir, socketPath } = await startLivenessServer(options?.socketParent)
  const token = randomBytes(16).toString('hex')
  const payload = `${JSON.stringify({ pid: process.pid, socket: socketPath, token })}\n`
  const tempFile = join(dirname(lockFile), `.default.lock.${token}.tmp`)

  const cleanupServer = async (): Promise<void> => {
    await closeServer(server)
    await rm(socketDir, { recursive: true, force: true })
  }

  try {
    await writeFile(tempFile, payload, { flag: 'wx', mode: 0o600 })
    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
      try {
        await link(tempFile, lockFile)
        await unlinkIfPresent(tempFile)
        let released = false
        return {
          release: async () => {
            if (released) return
            released = true
            try {
              const current = await readLockFile(lockFile)
              if (current !== null && parseLockRecord(current)?.token === token) {
                await unlinkIfPresent(lockFile)
              }
            } finally {
              await cleanupServer()
            }
          }
        }
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error
      }

      const existingText = await readLockFile(lockFile)
      if (existingText === null) continue
      const existing = parseLockRecord(existingText)
      if (existing !== null && (await isLockHolderAlive(existing))) {
        await unlinkIfPresent(tempFile)
        await cleanupServer()
        return null
      }

      // Stale or corrupt lock: remove it only if another instance hasn't already replaced it.
      const latestText = await readLockFile(lockFile)
      if (latestText === existingText) {
        await unlinkIfPresent(lockFile)
      }
    }

    await unlinkIfPresent(tempFile)
    await cleanupServer()
    return null
  } catch (error) {
    await unlinkIfPresent(tempFile).catch(() => undefined)
    await cleanupServer().catch(() => undefined)
    throw error
  }
}
