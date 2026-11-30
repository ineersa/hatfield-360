import { dirname, relative, sep } from 'node:path'
import {
  EDITOR_FILE_LIMITS,
  type ChangeMarkerBase,
  type EditorBaseText
} from '../../shared/editor-api'
import { currentPullRequestBase } from './review'
import { query } from './source-control'

const NONE: EditorBaseText = { status: 'none' }

const commitOf = async (top: string, ref: string): Promise<string | null> => {
  const commit = await query(top, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${ref}^{commit}`
  ])
  return commit.exitCode === 0 ? commit.stdout.trim() : null
}

/**
 * The commit to compare with in the repository at `top`: HEAD, or with `base` (a branch name, as a
 * pull request names what it merges into) where HEAD left it, from origin's copy when there is one.
 * Null when there is nothing to compare with: no commits yet, or `base` exists nowhere here.
 */
async function baseCommit(top: string, base: string | null): Promise<string | null> {
  const head = await commitOf(top, 'HEAD')
  if (head === null || base === null) return head
  const branch = (await commitOf(top, `origin/${base}`)) ?? (await commitOf(top, base))
  if (branch === null) return null
  const fork = await query(top, ['merge-base', head, branch])
  return fork.exitCode === 0 ? fork.stdout.trim() : null
}

/**
 * `file`'s text (a real path, links resolved) at HEAD, or at where HEAD left the branch `base`;
 * nothing for a file git doesn't track, a binary or a huge one, or when there is no such point.
 */
export async function baseTextAgainst(file: string, base: string | null): Promise<EditorBaseText> {
  const top = await query(dirname(file), ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return NONE
  const root = top.stdout.trim()
  const path = relative(root, file).split(sep).join('/')
  const tracked = await query(root, ['ls-files', '--cached', '-z', '--', `:(literal)${path}`])
  if (tracked.exitCode !== 0 || tracked.stdout === '') return NONE
  const head = await commitOf(root, 'HEAD')
  // Before the first commit every tracked line is new, against HEAD.
  if (head === null) return base === null ? { status: 'text', text: '' } : NONE
  const commit = await baseCommit(root, base)
  if (commit === null) return NONE
  const size = await query(root, ['cat-file', '-s', `${commit}:${path}`])
  if (size.exitCode !== 0) return { status: 'text', text: '' }
  if (Number(size.stdout.trim()) > EDITOR_FILE_LIMITS.editable) return NONE
  const blob = await query(root, ['cat-file', 'blob', `${commit}:${path}`])
  if (blob.exitCode !== 0) return NONE
  return blob.stdout.slice(0, EDITOR_FILE_LIMITS.sniff).includes('\0')
    ? NONE
    : { status: 'text', text: blob.stdout }
}

/**
 * What one set of `file`'s change markers compares with: HEAD for uncommitted changes, or for the
 * pull request, where the branch left the branch its open pull request merges into (none without one).
 */
export async function changeMarkerBase(
  file: string,
  base: ChangeMarkerBase
): Promise<EditorBaseText> {
  if (base === 'head') return baseTextAgainst(file, null)
  const top = await query(dirname(file), ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return NONE
  const pullRequestBase = await currentPullRequestBase(top.stdout.trim())
  return pullRequestBase === null ? NONE : baseTextAgainst(file, pullRequestBase)
}
