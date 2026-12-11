import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquireDefaultWorkspaceLock } from './default-workspace-lock'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'h360-lock-test-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('acquireDefaultWorkspaceLock', () => {
  it('blocks a second holder until the first releases the lock', async () => {
    await withTempDir(async (dir) => {
      const lockFile = join(dir, 'workspaces', 'default.lock')
      const first = await acquireDefaultWorkspaceLock(lockFile)
      expect(first).not.toBeNull()
      try {
        expect(await acquireDefaultWorkspaceLock(lockFile)).toBeNull()
      } finally {
        await first?.release()
      }

      const second = await acquireDefaultWorkspaceLock(lockFile)
      expect(second).not.toBeNull()
      await second?.release()
    })
  })

  it('replaces a stale lock whose holder process no longer exists', async () => {
    await withTempDir(async (dir) => {
      const lockFile = join(dir, 'default.lock')
      await writeFile(lockFile, JSON.stringify({ pid: 2147483647, token: 'dead-holder' }))

      const lock = await acquireDefaultWorkspaceLock(lockFile)
      expect(lock).not.toBeNull()
      try {
        expect(JSON.parse(await readFile(lockFile, 'utf8'))).toMatchObject({ pid: process.pid })
      } finally {
        await lock?.release()
      }
    })
  })

  it('replaces a stale lock whose socket is closed even if the PID still exists', async () => {
    await withTempDir(async (dir) => {
      const deadSocket = join(dir, 'dead.sock')
      const server = createServer()
      const listening = once(server, 'listening')
      server.listen(deadSocket)
      await listening
      await new Promise<void>((resolve) => server.close(() => resolve()))

      const lockFile = join(dir, 'default.lock')
      await writeFile(
        lockFile,
        JSON.stringify({ pid: process.pid, socket: deadSocket, token: 'reused-pid' })
      )

      const lock = await acquireDefaultWorkspaceLock(lockFile)
      expect(lock).not.toBeNull()
      await lock?.release()
    })
  })

  it('replaces a corrupt lock file', async () => {
    await withTempDir(async (dir) => {
      const lockFile = join(dir, 'default.lock')
      await writeFile(lockFile, '{broken-json')

      const lock = await acquireDefaultWorkspaceLock(lockFile)
      expect(lock).not.toBeNull()
      await lock?.release()
    })
  })
})
