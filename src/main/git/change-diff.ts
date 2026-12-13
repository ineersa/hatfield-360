import { constants } from 'node:fs'
import { lstat, open, readlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EDITOR_FILE_LIMITS } from '../../shared/editor-api'
import type { ChangeDiff } from '../../shared/source-control-api'
import { resolveInsideRoots } from '../files/path-containment'
import { changedFiles, diffBase, query, repositoryPaths } from './source-control'

/** One side's text, or why it can't be shown. */
type Side = { status: 'side'; text: string } | Exclude<ChangeDiff, { status: 'text' }>

const side = (text: string): Side =>
  text.slice(0, EDITOR_FILE_LIMITS.sniff).includes('\0')
    ? { status: 'binary' }
    : { status: 'side', text }

/** The file at `base`; empty when it isn't there (added, or no commits yet). */
async function committedSide(root: string, base: string, path: string): Promise<Side> {
  const size = await query(root, ['cat-file', '-s', `${base}:${path}`])
  if (size.exitCode !== 0) return { status: 'side', text: '' }
  const bytes = Number(size.stdout.trim())
  if (bytes > EDITOR_FILE_LIMITS.editable) return { status: 'too-large', size: bytes }
  const blob = await query(root, ['cat-file', 'blob', `${base}:${path}`])
  return blob.exitCode === 0
    ? side(blob.stdout)
    : { status: 'unavailable', reason: blob.output.trim() || `git couldn't read ${path}.` }
}

/** The file in the working tree; empty when it's gone. A link is its target, as git records it, never followed. */
async function workingSide(root: string, path: string): Promise<Side> {
  const file = join(root, path)
  const info = await lstat(file).catch(() => null)
  // Gone, with its folder too maybe: nothing is read.
  if (info === null) return { status: 'side', text: '' }
  // A linked folder on the way could lead out of the repository.
  if ((await resolveInsideRoots(dirname(file), [root])) === null)
    return { status: 'unavailable', reason: `${path} is outside the repository.` }
  if (info.isSymbolicLink()) return side(await readlink(file))
  if (!info.isFile()) return { status: 'unavailable', reason: `${path} isn't a file.` }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const { size } = await handle.stat()
    if (size > EDITOR_FILE_LIMITS.editable) return { status: 'too-large', size }
    const buffer = Buffer.alloc(size)
    const { bytesRead } = await handle.read(buffer, 0, size, 0)
    return side(buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    await handle.close()
  }
}

/**
 * A changed file of the working tree at `root` as `hunk diff HEAD` compares it: HEAD's text (a
 * renamed file's from where it came from) against the working tree's.
 */
export async function changeDiff(root: string, requested: unknown): Promise<ChangeDiff> {
  const [path] = repositoryPaths(root, [requested])
  if (path === undefined) throw new Error('Invalid file path.')
  const [file] = await changedFiles(root, [path])
  if (file === undefined) return { status: 'unavailable', reason: `${path} has no changes.` }
  if (file.folder || file.nestedRepository)
    return { status: 'unavailable', reason: `${path} is a folder.` }
  const base = await diffBase(root)
  const [original, modified] = await Promise.all([
    committedSide(root, base, file.originalPath ?? file.path),
    workingSide(root, file.path)
  ])
  if (original.status !== 'side') return original
  if (modified.status !== 'side') return modified
  return { status: 'text', original: original.text, modified: modified.text }
}
