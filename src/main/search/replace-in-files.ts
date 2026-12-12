import { rgPath } from '@vscode/ripgrep'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { isDependencyFile } from '../../shared/dependency-folders'
import type {
  ReplaceFileOutcome,
  ReplaceFileRequest,
  ReplaceMatch,
  SearchQuery
} from '../../shared/search-api'
import { unpackedPath } from '../asar-unpacked-path'
import { writeFileInRoots } from '../files/guarded-file'
import { resolveInsideRoots } from '../files/path-containment'
import { MAX_FILE_BYTES, parseRipgrepLine, ripgrepArgs, ripgrepError } from './ripgrep-search'

/** `replacement` in the case `matched` was written in: all capitals, all lower case, or capitalised. */
function withCaseOf(matched: string, replacement: string): string {
  const upper = matched.toUpperCase()
  const lower = matched.toLowerCase()
  if (upper === lower) return replacement
  if (matched === upper) return replacement.toUpperCase()
  if (matched === lower) return replacement.toLowerCase()
  const first = matched.charAt(0)
  if (first !== first.toLowerCase())
    return replacement.charAt(0).toUpperCase() + replacement.slice(1)
  if (first !== first.toUpperCase())
    return replacement.charAt(0).toLowerCase() + replacement.slice(1)
  return replacement
}

/**
 * A replacement written as in JavaScript (`$1`, `$&`, `$$`) in ripgrep's syntax, where `$1a` would
 * name a group `1a`. Any other dollar sign is itself: `$this` and `${PATH}` name no group here.
 */
function ripgrepReplacement(replacement: string): string {
  return replacement.replace(/\$(\$|&|\d+)?/g, (_token, name: string | undefined) =>
    name === undefined || name === '$' ? '$$' : `\${${name === '&' ? '0' : name}}`
  )
}

export type ReplaceOptions = {
  query: SearchQuery
  replacement: string
  /** Plain text only: the replacement takes each match's case. */
  preserveCase: boolean
}

const positionKey = (line: number, start: number, end: number): string => `${line}:${start}:${end}`

/**
 * Every match ripgrep finds for the query in `text`, by position, with its replacement in regex
 * mode. ripgrep itself matches, so the matches and groups are the ones the search found.
 */
function ripgrepMatches(
  text: string,
  options: ReplaceOptions
): Promise<Map<string, string | null>> {
  const args = ripgrepArgs(options.query, ['-'])
  if (options.query.regex) {
    args.splice(args.indexOf('--'), 0, `--replace=${ripgrepReplacement(options.replacement)}`)
  }
  const child = spawn(unpackedPath(rgPath), args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
  const found = new Map<string, string | null>()
  let errors = ''
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = parseRipgrepLine(line, Number.POSITIVE_INFINITY)
    if (message?.kind !== 'match') return
    message.matches.forEach((match, index) => {
      found.set(
        positionKey(match.line, match.start, match.end),
        message.replacements[index] ?? null
      )
    })
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    if (errors.length < 4096) errors += chunk
  })
  // ripgrep stops reading at a bad regex; the text it didn't take doesn't matter then.
  child.stdin.on('error', () => undefined)
  child.stdin.end(text)
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    // `close` waits for the output to be read to its end.
    child.on('close', (code) => {
      if (code === 0 || code === 1) resolve(found)
      else reject(new Error(ripgrepError(errors)))
    })
  })
}

/**
 * `text` with the matches at `positions` (lines from 1, UTF-16 columns from 0, as the search
 * reports them) replaced, and how many were. A position ripgrep no longer matches isn't counted,
 * so fewer than asked means the text changed since the search. Line breaks, CRLF included, and a
 * byte order mark are kept as they are.
 */
export async function replaceInText(
  text: string,
  positions: readonly ReplaceMatch[],
  options: ReplaceOptions
): Promise<{ text: string; count: number }> {
  // ripgrep leaves a byte order mark out of its columns.
  const bom = text.startsWith('﻿') ? '﻿' : ''
  const body = text.slice(bom.length)
  // Without the \r of CRLF, which the search's columns leave out and `.` would take into a group.
  const found = await ripgrepMatches(body.replaceAll('\r\n', '\n'), options)
  const wanted = new Map<number, Map<string, ReplaceMatch>>()
  for (const position of positions) {
    const onLine = wanted.get(position.line) ?? new Map<string, ReplaceMatch>()
    onLine.set(positionKey(position.line, position.start, position.end), position)
    wanted.set(position.line, onLine)
  }
  const lines = body.split('\n')
  let count = 0
  for (const [line, onLine] of wanted) {
    const whole = lines[line - 1]
    if (whole === undefined) continue
    const cr = whole.endsWith('\r')
    let content = cr ? whole.slice(0, -1) : whole
    // From the end of the line, so the columns of the matches before stay right.
    const matches = [...onLine].toSorted(([, a], [, b]) => b.start - a.start)
    for (const [key, { start, end }] of matches) {
      if (!found.has(key) || end > content.length) continue
      const replaced = options.query.regex
        ? (found.get(key) ?? '')
        : options.preserveCase
          ? withCaseOf(content.slice(start, end), options.replacement)
          : options.replacement
      content = content.slice(0, start) + replaced + content.slice(end)
      count += 1
    }
    lines[line - 1] = content + (cr ? '\r' : '')
  }
  return { text: bom + lines.join('\n'), count }
}

const failed = (path: string, error: string): ReplaceFileOutcome => ({
  path,
  status: 'failed',
  error
})

/**
 * Replaces the requested matches in one file inside `roots`: in the text of an open tab with unsaved
 * changes when the request carries it (handed back, the file untouched), otherwise on disk. The file
 * is left alone when it is outside the roots, in a dependency folder, read-only, not UTF-8 text, or
 * no longer has the matches the search found.
 */
export async function replaceInFile(
  request: ReplaceFileRequest,
  options: ReplaceOptions,
  roots: string[]
): Promise<ReplaceFileOutcome> {
  const { path, matches } = request
  const wanted = new Set(matches.map(({ line, start, end }) => positionKey(line, start, end))).size
  const stale = 'It changed since the search: search again.'
  try {
    const real = await resolveInsideRoots(path, roots)
    if (real === null) return failed(path, 'Not inside the workspace.')
    if (isDependencyFile(path) || isDependencyFile(real)) {
      return failed(path, 'It is in a dependency folder, which is read-only here.')
    }
    if (request.text !== undefined) {
      const edited = await replaceInText(request.text, matches, options)
      if (edited.count !== wanted) {
        return failed(path, 'Its unsaved changes moved the matches: save it and search again.')
      }
      return { path, status: 'edited', count: edited.count, text: edited.text }
    }
    const before = await stat(real)
    if (!before.isFile()) return failed(path, 'Not a file.')
    // The search never looks in larger files, so never reports matches in them.
    if (before.size > MAX_FILE_BYTES) return failed(path, 'It is too large to replace in.')
    const writable = await access(real, constants.W_OK).then(
      () => true,
      () => false
    )
    if (!writable) return failed(path, 'It is read-only.')
    const bytes = await readFile(real)
    const text = bytes.toString('utf8')
    if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes)) {
      return failed(path, 'It is not UTF-8 text.')
    }
    const replaced = await replaceInText(text, matches, options)
    if (replaced.count !== wanted) return failed(path, stale)
    const after = await stat(real)
    if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) return failed(path, stale)
    await writeFileInRoots(path, replaced.text, roots)
    return { path, status: 'written', count: replaced.count }
  } catch (error) {
    return failed(path, error instanceof Error ? error.message : String(error))
  }
}
