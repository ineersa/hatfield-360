import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { isDependencyFile } from '../../shared/dependency-folders'
import type {
  ReplaceFileOutcome,
  ReplaceFileRequest,
  ReplaceMatch,
  SearchQuery
} from '../../shared/search-api'
import { writeFileInRoots } from '../files/guarded-file'
import { resolveInsideRoots } from '../files/path-containment'

type MatchOptions = Pick<SearchQuery, 'text' | 'regex' | 'matchCase' | 'wholeWord'>

/** A word character as ripgrep's Unicode `\w` has it. */
const WORD = String.raw`[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}]`

/** The search as a JavaScript regex, matching on one line what ripgrep matched there. */
function searchRegExp(query: MatchOptions): RegExp {
  const pattern = query.regex ? query.text : query.text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  // Like ripgrep's --word-regexp: no word character right before or after the match.
  const source = query.wholeWord ? `(?<!${WORD})(?:${pattern})(?!${WORD})` : pattern
  try {
    return new RegExp(source, query.matchCase ? 'gu' : 'giu')
  } catch (error) {
    throw new Error(
      `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
}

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

/** A regex replacement for one match: `$1`…`$99` its groups, `$&` all of it, `$$` a dollar sign. */
function expandGroups(replacement: string, match: RegExpExecArray): string {
  return replacement.replace(/\$(\$|&|\d{1,2})/g, (token, name: string) => {
    if (name === '$') return '$'
    if (name === '&') return match[0]
    // `$10` with fewer than ten groups is `$1` then a 0, as in JavaScript's own replace.
    const two = Number(name)
    if (two > 0 && two < match.length) return match[two] ?? ''
    const one = Number(name.charAt(0))
    if (name.length === 2 && one > 0 && one < match.length)
      return (match[one] ?? '') + name.charAt(1)
    return token
  })
}

export type ReplaceOptions = {
  query: MatchOptions
  replacement: string
  /** Plain text only: the replacement takes each match's case. */
  preserveCase: boolean
}

const positionKey = (start: number, end: number): string => `${start}:${end}`

/**
 * `text` with the matches at `positions` (lines from 1, UTF-16 columns from 0, as the search
 * reports them) replaced, and how many were. A position the search no longer matches isn't
 * counted, so fewer than asked means the text changed since the search. Line breaks, CRLF
 * included, are kept as they are: matches never span them, as in ripgrep's line-by-line search.
 */
export function replaceMatches(
  text: string,
  positions: readonly ReplaceMatch[],
  options: ReplaceOptions
): { text: string; count: number } {
  const wanted = new Map<number, Set<string>>()
  for (const { line, start, end } of positions) {
    const keys = wanted.get(line) ?? new Set<string>()
    keys.add(positionKey(start, end))
    wanted.set(line, keys)
  }
  const regex = searchRegExp(options.query)
  const lines = text.split('\n')
  let count = 0
  for (const [line, keys] of wanted) {
    const whole = lines[line - 1]
    if (whole === undefined) continue
    const cr = whole.endsWith('\r')
    const content = cr ? whole.slice(0, -1) : whole
    let result = ''
    let from = 0
    regex.lastIndex = 0
    for (let match = regex.exec(content); match !== null; match = regex.exec(content)) {
      const start = match.index
      const end = start + match[0].length
      // An empty match moves on a character, so the search can't stall on it.
      if (end === start)
        regex.lastIndex = start + ((content.codePointAt(start) ?? 0) > 0xffff ? 2 : 1)
      if (!keys.has(positionKey(start, end))) continue
      const replaced = options.query.regex
        ? expandGroups(options.replacement, match)
        : options.preserveCase
          ? withCaseOf(match[0], options.replacement)
          : options.replacement
      result += content.slice(from, start) + replaced
      from = end
      count += 1
    }
    lines[line - 1] = result + content.slice(from) + (cr ? '\r' : '')
  }
  return { text: lines.join('\n'), count }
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
  const wanted = new Set(matches.map((match) => `${match.line}:${match.start}:${match.end}`)).size
  const stale = 'It changed since the search: search again.'
  try {
    const real = await resolveInsideRoots(path, roots)
    if (real === null) return failed(path, 'Not inside the workspace.')
    if (isDependencyFile(path) || isDependencyFile(real)) {
      return failed(path, 'It is in a dependency folder, which is read-only here.')
    }
    if (request.text !== undefined) {
      const edited = replaceMatches(request.text, matches, options)
      if (edited.count !== wanted) {
        return failed(path, 'Its unsaved changes moved the matches: save it and search again.')
      }
      return { path, status: 'edited', count: edited.count, text: edited.text }
    }
    const before = await stat(real)
    if (!before.isFile()) return failed(path, 'Not a file.')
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
    const replaced = replaceMatches(text, matches, options)
    if (replaced.count !== wanted) return failed(path, stale)
    const after = await stat(real)
    if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) return failed(path, stale)
    await writeFileInRoots(path, replaced.text, roots)
    return { path, status: 'written', count: replaced.count }
  } catch (error) {
    return failed(path, error instanceof Error ? error.message : String(error))
  }
}
