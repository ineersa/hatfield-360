import { dirname, relative, sep } from 'node:path'
import { EDITOR_FILE_LIMITS, type BlameCommit, type EditorBlame } from '../../shared/editor-api'
import { runGitWithOutput } from './git-command'
import { query } from './source-control'

const NONE: EditorBlame = { status: 'none' }

/** A line's header in `git blame --porcelain`: its commit, its line in that commit, its line now. */
const HEADER = /^([0-9a-f]{40,64}) \d+ (\d+)/

type BlameHeaders = Omit<BlameCommit, 'message'>

/**
 * `git blame --porcelain` output as each line's commit hash (null when not committed yet) and each
 * commit's author, time and summary. A commit's fields follow only its first line's header.
 */
export function parseBlamePorcelain(output: string): {
  commits: Map<string, BlameHeaders>
  lines: (string | null)[]
} {
  const commits = new Map<string, BlameHeaders>()
  const lines: (string | null)[] = []
  let current: BlameHeaders | null = null
  for (const row of output.split('\n')) {
    // The line's own text, which ends its entry.
    if (row.startsWith('\t')) {
      current = null
      continue
    }
    const header = HEADER.exec(row)
    if (header) {
      const [, hash = '', line = '0'] = header
      lines[Number(line) - 1] = /^0+$/.test(hash) ? null : hash
      current = commits.get(hash) ?? { hash, author: '', authorTime: 0, summary: '' }
      commits.set(hash, current)
      continue
    }
    if (!current) continue
    const space = row.indexOf(' ')
    const key = space === -1 ? row : row.slice(0, space)
    const value = space === -1 ? '' : row.slice(space + 1)
    if (key === 'author') current.author = value
    else if (key === 'author-time') current.authorTime = Number(value) * 1000
    else if (key === 'summary') current.summary = value
  }
  for (const [hash] of commits) if (/^0+$/.test(hash)) commits.delete(hash)
  return { commits, lines: Array.from(lines, (hash) => hash ?? null) }
}

/** Each commit's whole message, by hash, read in one `git log` run. */
async function messages(root: string, hashes: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  if (hashes.length === 0) return found
  const log = await runGitWithOutput(
    root,
    ['log', '--no-walk=unsorted', '--stdin', '-z', '--format=%H%n%B'],
    { parsed: true, input: `${hashes.join('\n')}\n` }
  )
  if (log.exitCode !== 0) return found
  for (const record of log.stdout.split('\0')) {
    const newline = record.indexOf('\n')
    if (newline > 0) found.set(record.slice(0, newline), record.slice(newline + 1).trimEnd())
  }
  return found
}

/**
 * Who last changed each line of `contents`, the editor's text of `file` (a real path, links
 * resolved): git blames the text as given, so lines edited since the last commit are uncommitted.
 */
export async function blameText(file: string, contents: string): Promise<EditorBlame> {
  if (contents.slice(0, EDITOR_FILE_LIMITS.sniff).includes('\0')) return NONE
  const top = await query(dirname(file), ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return NONE
  const root = top.stdout.trim()
  const path = relative(root, file).split(sep).join('/')
  const tracked = await query(root, ['ls-files', '--cached', '-z', '--', `:(literal)${path}`])
  if (tracked.exitCode !== 0 || tracked.stdout === '') return NONE
  const blame = await runGitWithOutput(
    root,
    ['blame', '--porcelain', '--contents', '-', '--', path],
    { parsed: true, input: contents }
  )
  if (blame.exitCode !== 0) return NONE
  const { commits, lines } = parseBlamePorcelain(blame.stdout)
  const full = await messages(root, [...commits.keys()])
  return {
    status: 'blame',
    commits: Object.fromEntries(
      [...commits].map(([hash, commit]) => [
        hash,
        { ...commit, message: full.get(hash) ?? commit.summary }
      ])
    ),
    lines
  }
}
