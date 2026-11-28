import { dirname, relative, sep } from 'node:path'
import { EDITOR_FILE_LIMITS, type EditorBaseText } from '../../shared/editor-api'
import type { ChangeMarkerBase } from '../../shared/settings-api'
import { reviewBase } from './review'
import { query } from './source-control'

const NONE: EditorBaseText = { status: 'none' }

/** The commit `base` names in the repository at `top`, or null when there is none (no commits yet). */
async function baseCommit(top: string, base: ChangeMarkerBase): Promise<string | null> {
  const head = await query(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (head.exitCode !== 0) return null
  const branchBase = base === 'branch' ? await reviewBase(top) : null
  if (branchBase === null) return head.stdout.trim()
  // Without a common commit there is nothing the branch left from: HEAD, as for uncommitted changes.
  const fork = await query(top, ['merge-base', 'HEAD', branchBase])
  return fork.exitCode === 0 ? fork.stdout.trim() : head.stdout.trim()
}

/**
 * The text change markers compare `file` (a real path, links resolved) with: its blob at HEAD or
 * where the branch left its base (the base `Review Branch` uses, HEAD when the repository has none).
 */
export async function changeMarkerBase(
  file: string,
  base: ChangeMarkerBase
): Promise<EditorBaseText> {
  const top = await query(dirname(file), ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return NONE
  const root = top.stdout.trim()
  const path = relative(root, file).split(sep).join('/')
  const tracked = await query(root, ['ls-files', '--cached', '-z', '--', `:(literal)${path}`])
  if (tracked.exitCode !== 0 || tracked.stdout === '') return NONE
  const commit = await baseCommit(root, base)
  if (commit === null) return { status: 'text', text: '' }
  const size = await query(root, ['cat-file', '-s', `${commit}:${path}`])
  if (size.exitCode !== 0) return { status: 'text', text: '' }
  if (Number(size.stdout.trim()) > EDITOR_FILE_LIMITS.editable) return NONE
  const blob = await query(root, ['cat-file', 'blob', `${commit}:${path}`])
  if (blob.exitCode !== 0) return NONE
  return blob.stdout.slice(0, EDITOR_FILE_LIMITS.sniff).includes('\0')
    ? NONE
    : { status: 'text', text: blob.stdout }
}
