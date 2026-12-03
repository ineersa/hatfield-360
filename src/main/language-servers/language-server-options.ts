import { type ParseError, parse } from 'jsonc-parser'
import {
  LANGUAGE_SERVER_OPTION_BLOCKS,
  type LanguageServerOptionBlock
} from '../../shared/language-server-settings-api'
import { isPlainObject } from '../../shared/plain-object'
import { describeParseError, lineOf } from '../settings/settings-document'

type JsonObject = Record<string, unknown>

/** What a file sets for one server, each block merged over main's own. */
export type ServerOptions = Partial<Record<LanguageServerOptionBlock, JsonObject>>
export type OptionsByServer = Record<string, ServerOptions>

/** Paths into each block, as `['intelephense', 'files', 'exclude']`. */
export type OptionPaths = Partial<Record<LanguageServerOptionBlock, string[][]>>

/** The parts of a server's configuration the options files change. */
type Configurable = Partial<Record<LanguageServerOptionBlock, JsonObject>>

/**
 * Names of options a workspace file may never set, at any depth: they name a program to run, files
 * or folders to read or write, or the environment or arguments a server's tools run with
 * (`extraEnv`, `includePaths`, `server`, `logFile`, `targetDir`, `extraArgs`, `buildFlags`; not
 * `environment`, which holds versions, or `profile`). A workspace file can come with a repository.
 */
const WORKSPACE_REFUSED_NAME = /command|exec|sysroot|licen[cs]e|(?:args|env|flags|paths?|server)$/i
const WORKSPACE_REFUSED_PLACE = /(?:^(?:file|dir|directory|folder)|File|Dir|Directory|Folder)$/

const refusedName = (name: string): boolean =>
  WORKSPACE_REFUSED_NAME.test(name) || WORKSPACE_REFUSED_PLACE.test(name)

/**
 * Reads language-servers.json (JSON with comments and trailing commas). Entries for no known server,
 * or not shaped as one, are left out with a problem; a file that isn't an object keeps nothing, so
 * the caller keeps the last good options.
 */
export function parseLanguageServersFile(
  text: string,
  servers: readonly string[]
): { options: OptionsByServer | null; problems: string[] } {
  if (text.trim() === '') return { options: {}, problems: [] }
  const errors: ParseError[] = []
  const data: unknown = parse(text, errors, { allowTrailingComma: true })
  const [error] = errors
  if (error) {
    return {
      options: null,
      problems: [
        `language-servers.json has an error on line ${String(lineOf(text, error.offset))} (${describeParseError(error)}); the last good options stay in force.`
      ]
    }
  }
  if (!isPlainObject(data)) {
    return {
      options: null,
      problems: ['language-servers.json must be an object keyed by server name.']
    }
  }
  return serverEntries(data, servers, 'language-servers.json')
}

/**
 * The `languageServers` block of a workspace file: as language-servers.json, less the options a
 * workspace may not set, which are listed by server as dotted paths.
 */
export function parseWorkspaceOptions(
  value: unknown,
  servers: readonly string[],
  refusedFor: (server: string) => OptionPaths
): { options: OptionsByServer; refused: Record<string, string[]>; problems: string[] } {
  if (value === undefined) return { options: {}, refused: {}, problems: [] }
  if (!isPlainObject(value)) {
    return {
      options: {},
      refused: {},
      problems: ['The workspace file\'s "languageServers" must be an object keyed by server name.']
    }
  }
  const { options, problems } = serverEntries(value, servers, 'The workspace file')
  const refused: Record<string, string[]> = {}
  const kept: OptionsByServer = {}
  for (const [server, entry] of Object.entries(options)) {
    const paths = refusedFor(server)
    const dropped: string[] = []
    const allowed: ServerOptions = {}
    for (const block of LANGUAGE_SERVER_OPTION_BLOCKS) {
      const set = entry[block]
      if (set === undefined) continue
      allowed[block] = withoutRefused(set, [], paths[block] ?? [], (path) =>
        dropped.push([block, ...path].join('.'))
      )
    }
    kept[server] = allowed
    if (dropped.length > 0) refused[server] = dropped
  }
  return { options: kept, refused, problems }
}

function serverEntries(
  data: JsonObject,
  servers: readonly string[],
  where: string
): { options: OptionsByServer; problems: string[] } {
  const options: OptionsByServer = {}
  const problems: string[] = []
  for (const [server, entry] of Object.entries(data)) {
    if (!servers.includes(server)) {
      problems.push(
        `${where} names "${server}", which isn't a language server (${servers.join(', ')}).`
      )
      continue
    }
    if (!isPlainObject(entry)) {
      problems.push(`${where}: "${server}" must be an object.`)
      continue
    }
    const read: ServerOptions = {}
    for (const [block, value] of Object.entries(entry)) {
      if (!isBlock(block)) {
        problems.push(
          `${where}: "${server}" has "${block}"; only "settings" and "initializationOptions" are read.`
        )
      } else if (!isPlainObject(value)) {
        problems.push(`${where}: "${server}.${block}" must be an object.`)
      } else {
        read[block] = value
      }
    }
    options[server] = read
  }
  return { options, problems }
}

const isBlock = (name: string): name is LanguageServerOptionBlock =>
  (LANGUAGE_SERVER_OPTION_BLOCKS as readonly string[]).includes(name)

const startsWith = (path: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= path.length && prefix.every((part, index) => path[index] === part)

function withoutRefused(
  options: JsonObject,
  at: string[],
  refused: string[][],
  drop: (path: string[]) => void
): JsonObject {
  const kept: JsonObject = {}
  for (const [name, value] of Object.entries(options)) {
    // gopls reads `build.env` as `env`: a dotted name is the path it spells.
    const path = [...at, ...name.split('.')]
    if (refusedName(name) || refused.some((each) => startsWith(path, each))) drop(path)
    else kept[name] = withoutRefusedIn(value, path, refused, drop)
  }
  return kept
}

/** A value with refused options taken out of every object in it, lists' items included. */
function withoutRefusedIn(
  value: unknown,
  path: string[],
  refused: string[][],
  drop: (path: string[]) => void
): unknown {
  if (isPlainObject(value)) return withoutRefused(value, path, refused, drop)
  if (Array.isArray(value))
    return value.map((item, index) =>
      withoutRefusedIn(item, [...path, String(index)], refused, drop)
    )
  return value
}

/**
 * `over` merged into `base`: objects key by key, anything else (lists included) replaced. With
 * `keepObjects`, an object is only ever merged into, never replaced by another kind of value.
 */
function deepMerge(base: JsonObject, over: JsonObject, keepObjects: boolean): JsonObject {
  const merged: JsonObject = { ...base }
  for (const [name, value] of Object.entries(over)) {
    const under = merged[name]
    if (!isPlainObject(under)) merged[name] = value
    else if (isPlainObject(value)) merged[name] = deepMerge(under, value, keepObjects)
    else if (!keepObjects) merged[name] = value
  }
  return merged
}

function valueAt(options: JsonObject | undefined, path: readonly string[]): unknown {
  let value: unknown = options
  for (const part of path) value = isPlainObject(value) ? value[part] : undefined
  return value
}

/** `options` with the value at `path` set, or removed when `value` is undefined. */
function withValueAt(options: JsonObject, path: readonly string[], value: unknown): JsonObject {
  const [first, ...rest] = path
  if (first === undefined) return options
  const copy = { ...options }
  if (rest.length === 0) {
    if (value === undefined) delete copy[first]
    else copy[first] = value
    return copy
  }
  const inner = copy[first]
  if (!isPlainObject(inner)) {
    if (value === undefined) return copy
    copy[first] = withValueAt({}, rest, value)
  } else {
    copy[first] = withValueAt(inner, rest, value)
  }
  return copy
}

/**
 * Main's configuration with the user's options merged over it, then the workspace's, and the options
 * main owns put back as main set them. The workspace can't replace an object: `"cargo": null` would
 * take out the options inside it that a workspace may not set.
 */
export function mergeOptions<Configuration extends Configurable>(
  base: Configuration,
  { user, workspace }: { user?: ServerOptions | undefined; workspace?: ServerOptions | undefined },
  owned: OptionPaths
): Configuration {
  const merged: Configuration = { ...base }
  for (const block of LANGUAGE_SERVER_OPTION_BLOCKS) {
    const [users, workspaces] = [user?.[block], workspace?.[block]]
    if (!users && !workspaces) continue
    let options = deepMerge(base[block] ?? {}, users ?? {}, false)
    options = deepMerge(options, workspaces ?? {}, true)
    for (const path of owned[block] ?? []) {
      options = withValueAt(options, path, valueAt(base[block], path))
    }
    merged[block] = options
  }
  return merged
}

/** Whether two option values hold the same JSON, whatever order their keys were set in. */
export function sameOptions(a: unknown, b: unknown): boolean {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a)
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && sameOptions(a[key], b[key]))
    )
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((each, index) => sameOptions(each, b[index]))
  }
  return a === b
}
