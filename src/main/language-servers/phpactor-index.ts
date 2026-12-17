import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'
import { escapeGlob, type IgnoreRule } from '../git/ignore-rules'
import { projectIgnoreRules } from './project-ignore-rules'

/** Phpactor's own `indexer.exclude_patterns`, which a configured list replaces rather than adds to. */
const PHPACTOR_DEFAULT_EXCLUDE = [
  '/vendor/**/Tests/**/*',
  '/vendor/**/tests/**/*',
  '/vendor/composer/**/*',
  '/vendor/rector/rector/stubs-rector'
]

/** Any one character but a separator, where no glob names the character itself. */
const ONE_CHARACTER = '[^/]'

/**
 * A character as Phpactor's globs (webmozart/glob) take it literally. They can't escape one:
 * Phpactor joins each pattern to the root with Symfony's `Path::join`, which turns `\` into `/`.
 * `[` reads literally as `[[]` and `]` outside a class as itself; `*`, `?`, `{` and `}` stay special
 * even in a class, so they and `\` match any one character, which can only leave out a little more.
 */
function literalCharacter(character: string): string {
  if (character === '[') return '[[]'
  if ('*?{}\\'.includes(character)) return ONE_CHARACTER
  return character
}

const literal = (text: string): string => text.replace(/[[*?{}\\]/g, literalCharacter)

/** A git bracket expression starting at `start`: its glob and where it ends, or null for a plain `[`. */
function bracket(pattern: string, start: number): { glob: string; end: number } | null {
  let at = start + 1
  const negated = pattern[at] === '!' || pattern[at] === '^'
  if (negated) at += 1
  // A `]` first is a member, not the end.
  const close = pattern.indexOf(']', pattern[at] === ']' ? at + 1 : at)
  if (close === -1) return null
  const members = pattern.slice(at, close)
  // A class's own members, but no wildcard, brace or separator, which webmozart reads inside one too.
  const plain = members !== '' && !/[\\\]/*?{}[]/.test(members)
  return {
    glob: plain ? `[${negated ? '^' : ''}${members}]` : ONE_CHARACTER,
    end: close
  }
}

/** A git pattern's glob for webmozart/glob: the same wildcards, every other character literal. */
function gitPatternGlob(pattern: string): string {
  let glob = ''
  for (let at = 0; at < pattern.length; at += 1) {
    const character = pattern[at] ?? ''
    if (character === '\\') {
      at += 1
      glob += at < pattern.length ? literalCharacter(pattern[at] ?? '') : ''
    } else if (character === '*') glob += '*'
    else if (character === '?') glob += ONE_CHARACTER
    else if (character === '[') {
      const found = bracket(pattern, at)
      glob += found === null ? literalCharacter('[') : found.glob
      if (found !== null) at = found.end
    } else glob += literalCharacter(character)
  }
  return glob
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

/** Whether one segment of a git pattern matches the folder name `name`. */
function segmentMatches(segment: string, name: string): boolean {
  let source = ''
  for (let at = 0; at < segment.length; at += 1) {
    const character = segment[at] ?? ''
    if (character === '\\') {
      at += 1
      source += escapeRegExp(segment[at] ?? '')
    } else if (character === '*') source += '.*'
    else if (character === '?') source += '.'
    else if (character === '[') {
      const found = bracket(segment, at)
      source += found === null ? '\\[' : found.glob === ONE_CHARACTER ? '.' : found.glob
      if (found !== null) at = found.end
    } else source += escapeRegExp(character)
  }
  try {
    return new RegExp(`^${source}$`).test(name)
  } catch {
    return false
  }
}

type Placed = { glob: string; folderOnly: boolean }

/**
 * A rule's git pattern relative to its base, and whether it names only folders. `ignoreRules` gives
 * a folder-only rule one glob, ending in a globstar, and any other two; an unanchored one starts
 * with a globstar folder.
 */
function rulePattern(rule: IgnoreRule): { pattern: string; folderOnly: boolean } | null {
  const prefix = `${escapeGlob(rule.base)}/`
  const first = rule.globs[0]
  if (first === undefined || !first.startsWith(prefix)) return null
  const folderOnly = rule.globs.length === 1
  const pattern = first.slice(prefix.length)
  return { pattern: folderOnly ? pattern.replace(/\/\*\*$/, '') : pattern, folderOnly }
}

/** A rule as a glob relative to `root`, or null when it names nothing below it. */
function placeRule(root: string, rule: IgnoreRule): Placed | null {
  const found = rulePattern(rule)
  if (found === null) return null
  const { pattern, folderOnly } = found
  const fromBase = relative(rule.base, root)
  if (fromBase === '') return { glob: gitPatternGlob(pattern), folderOnly }
  if (fromBase.startsWith('..')) {
    // A .gitignore further down: its folder, literally, then its pattern.
    const toBase = relative(root, rule.base)
    if (toBase === '' || toBase.startsWith('..')) return null
    return { glob: `${literal(toBase)}/${gitPatternGlob(pattern)}`, folderOnly }
  }
  // From above the root: the root's own folders come off the pattern's front.
  let segments = pattern.split('/')
  for (const name of fromBase.split('/')) {
    const [segment] = segments
    // `**` stands for the rest of the way down to the root and any folders below it.
    if (segment === '**') break
    // A rule ending at or above the root ignores it whole; the project still is the one opened.
    if (segment === undefined || segments.length === 1 || !segmentMatches(segment, name))
      return null
    segments = segments.slice(1)
  }
  return { glob: gitPatternGlob(segments.join('/')), folderOnly }
}

/** The files a root-relative glob of a path names: the path itself, unless only a folder, and all under it. */
function filesOf({ glob, folderOnly }: Placed): string[] {
  if (glob.endsWith('/**')) return [`/${glob}/*`]
  return folderOnly ? [`/${glob}/**/*`] : [`/${glob}`, `/${glob}/**/*`]
}

/** `path` relative to whichever of `roots` holds it, or null. */
function relativeIn(roots: readonly string[], path: string): string | null {
  for (const root of roots) {
    const inside = relative(root, path)
    if (inside !== '' && !inside.startsWith('..')) return inside
  }
  return null
}

/**
 * Phpactor's `indexer.exclude_patterns` for `root` (`real` is the path it resolves to): its defaults,
 * git's ignore rules, as Intelephense's exclusions take them (dependency folders stay indexed), and
 * the folders the user excluded, a dependency folder too. Patterns are relative to the root, as
 * Phpactor reads them.
 */
export function phpactorExclude(
  root: string,
  real: string,
  rules: readonly IgnoreRule[],
  excluded: readonly string[] = []
): string[] {
  const roots = [...new Set([real, root])]
  const fromRules = roots.flatMap((each) =>
    projectIgnoreRules(each, rules).flatMap((rule) => {
      const placed = placeRule(each, rule)
      return placed === null ? [] : filesOf(placed)
    })
  )
  const fromUser = excluded.flatMap((folder) => {
    const inside = relativeIn(roots, folder)
    return inside === null ? [] : [`/${literal(inside)}/**/*`]
  })
  return [...new Set([...PHPACTOR_DEFAULT_EXCLUDE, ...fromRules, ...fromUser])]
}

/**
 * The app's own index folder for `root` with these exclusions. Phpactor only adds to an index, so
 * one built with other exclusions would keep files they now leave out; each set gets its own,
 * named by a hash so neither the project's path nor its rules show in it.
 */
export function phpactorIndexPath(
  storage: string,
  root: string,
  exclude: readonly string[]
): string {
  const hash = createHash('sha256')
    .update(JSON.stringify([root, exclude]))
    .digest('hex')
    .slice(0, 24)
  return join(storage, 'phpactor', hash)
}
