import { mkdir, truncate } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type DefaultWorkspaceLock = {
  release: () => Promise<void>
}

const SQLITE_BUSY = 5
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

function sqliteErrorCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('errcode' in error)) return null
  return typeof error.errcode === 'number' ? error.errcode : null
}

/**
 * Acquires an OS-level exclusive lock (POSIX fcntl via SQLite `BEGIN EXCLUSIVE`) on `lockFile`,
 * returning null when another live instance holds it. The lock file is never unlinked so every
 * instance locks the same inode; on a crash (including SIGKILL), the kernel releases the lock
 * immediately with no stale-lock reclamation race.
 */
export async function acquireDefaultWorkspaceLock(
  lockFile: string
): Promise<DefaultWorkspaceLock | null> {
  await mkdir(dirname(lockFile), { recursive: true })

  for (let attempt = 0; attempt < 2; attempt++) {
    const db = new DatabaseSync(lockFile, { timeout: 0 })
    try {
      db.exec('BEGIN EXCLUSIVE')
      let released = false
      return {
        release: () => {
          if (released) return Promise.resolve()
          released = true
          try {
            db.exec('ROLLBACK')
          } finally {
            db.close()
          }
          return Promise.resolve()
        }
      }
    } catch (error) {
      db.close()
      const code = sqliteErrorCode(error)
      if (code === SQLITE_BUSY) return null
      if ((code === SQLITE_NOTADB || code === SQLITE_CORRUPT) && attempt === 0) {
        // Truncate in place to keep the same inode while clearing corrupt/legacy non-SQLite contents.
        await truncate(lockFile, 0)
        continue
      }
      throw error
    }
  }
  return null
}
