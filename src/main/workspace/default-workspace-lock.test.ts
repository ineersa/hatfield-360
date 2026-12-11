import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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

  it('recovers when a corrupt or legacy non-SQLite lock file is left on disk', async () => {
    await withTempDir(async (dir) => {
      const lockFile = join(dir, 'default.lock')
      await writeFile(lockFile, '{broken-json')

      const lock = await acquireDefaultWorkspaceLock(lockFile)
      expect(lock).not.toBeNull()
      try {
        expect(await acquireDefaultWorkspaceLock(lockFile)).toBeNull()
      } finally {
        await lock?.release()
      }
    })
  })

  it('grants ownership to only one caller when many race concurrently on an existing lock file', async () => {
    await withTempDir(async (dir) => {
      const lockFile = join(dir, 'workspaces', 'default.lock')
      await mkdir(join(dir, 'workspaces'), { recursive: true })
      await writeFile(lockFile, '')

      const results = await Promise.all(
        Array.from({ length: 10 }, () => acquireDefaultWorkspaceLock(lockFile))
      )
      const winners = results.filter((entry) => entry !== null)
      try {
        expect(winners).toHaveLength(1)
      } finally {
        await Promise.all(winners.map((lock) => lock.release()))
      }

      const afterRelease = await acquireDefaultWorkspaceLock(lockFile)
      expect(afterRelease).not.toBeNull()
      await afterRelease?.release()
    })
  })
})
