import { app } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '../files/atomic-write'
import { type VisibilityFile, visibilityFileOf, visibilityFileText } from './attention-visibility'

const FILE_NAME = 'github-attention-visibility.json'

const file = (): string => join(app.getPath('userData'), FILE_NAME)

/** The rules as last read or written; null until read, and while the file can't be trusted. */
let cached: VisibilityFile | null = null
/** Every change reads, decides and writes in turn: none starts from rules another is replacing. */
let changing: Promise<unknown> = Promise.resolve()
/** Counts writes: a read begun before one never puts the rules it replaced back in the cache. */
let written = 0

/**
 * The saved rules: none when there is no file; null when it can't be read or trusted, which is
 * read again next time rather than taken as empty.
 */
export async function readVisibility(): Promise<VisibilityFile | null> {
  if (cached !== null) return cached
  const before = written
  const text = await readFile(file(), 'utf8').catch((error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'ENOENT' ? null : undefined
  )
  if (written !== before) return cached
  if (text === undefined) return null
  cached = visibilityFileOf(text)
  return cached
}

/**
 * Runs `change` on the rules as saved, alone: it returns the rules to write, if any, and its
 * answer. The rules held change only once the file is written; a file that can't be read is
 * never written over.
 */
export function changeVisibilityFile<T>(
  change: (file: VisibilityFile | null) => Promise<{ write: VisibilityFile | null; answer: T }>
): Promise<T> {
  const run = changing.then(async () => {
    const before = await readVisibility()
    const { write, answer } = await change(before)
    if (write === null || before === null) return answer
    // Readable by the user only, from the first write on.
    await writeFileAtomic(file(), visibilityFileText(write), { mode: 0o600 })
    written++
    cached = write
    return answer
  })
  changing = run.catch(() => undefined)
  return run
}
