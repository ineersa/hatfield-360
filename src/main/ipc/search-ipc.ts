import type { WebContents } from 'electron'
import { isPlainObject } from '../../shared/plain-object'
import { EDITOR_FILE_LIMITS } from '../../shared/editor-api'
import {
  SEARCH_CHANNELS,
  SEARCH_MATCH_LIMIT,
  type ReplaceFileOutcome,
  type ReplaceFileRequest,
  type ReplaceMatch,
  type SearchEvent,
  type SearchQuery
} from '../../shared/search-api'
import { fileRoots } from '../files/file-roots'
import { isPathInside, resolveInsideRoots } from '../files/path-containment'
import { replaceInFile } from '../search/replace-in-files'
import { startRipgrep } from '../search/ripgrep-search'
import { SearchRuns } from '../search/search-runs'
import { handleTrusted } from './trusted-ipc'

/** Longer than any search box holds; a longer query is a bug or abuse. */
const MAX_TEXT = 10_000
/** More folders than anyone selects in the tree. */
const MAX_SCOPE = 500

function parseQuery(value: unknown): SearchQuery {
  if (!isPlainObject(value)) throw new Error('Expected a search query')
  const { text, regex, matchCase, wholeWord, fileMask, includeNonProject, scope } = value
  if (typeof text !== 'string' || text === '' || text.length > MAX_TEXT) {
    throw new Error('Expected search text')
  }
  if (
    typeof regex !== 'boolean' ||
    typeof matchCase !== 'boolean' ||
    typeof wholeWord !== 'boolean' ||
    typeof includeNonProject !== 'boolean'
  ) {
    throw new Error('Expected search options')
  }
  if (typeof fileMask !== 'string' || fileMask.length > MAX_TEXT) {
    throw new Error('Expected a file mask')
  }
  if (
    !Array.isArray(scope) ||
    scope.length > MAX_SCOPE ||
    !scope.every((path): path is string => typeof path === 'string' && path !== '')
  ) {
    throw new Error('Expected a list of folders')
  }
  return { text, regex, matchCase, wholeWord, fileMask, includeNonProject, scope }
}

const isPosition = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function parseMatch(value: unknown): ReplaceMatch {
  if (!isPlainObject(value)) throw new Error('Expected a match')
  const { line, start, end } = value
  if (!isPosition(line) || !isPosition(start) || !isPosition(end) || line < 1 || end < start) {
    throw new Error('Expected where a match is')
  }
  return { line, start, end }
}

/** The files to replace in, with no more matches than one search finds. */
function parseReplaceFiles(value: unknown): ReplaceFileRequest[] {
  if (!Array.isArray(value) || value.length > SEARCH_MATCH_LIMIT) {
    throw new Error('Expected the files to replace in')
  }
  let total = 0
  return value.map((file: unknown) => {
    if (!isPlainObject(file)) throw new Error('Expected a file to replace in')
    const { path, matches, text } = file
    if (typeof path !== 'string' || path === '') throw new Error('Expected a file path')
    if (!Array.isArray(matches) || matches.length === 0) throw new Error('Expected matches')
    total += matches.length
    if (total > SEARCH_MATCH_LIMIT) throw new Error('Expected fewer matches')
    if (text !== undefined && typeof text !== 'string') throw new Error("Expected the tab's text")
    const parsed = { path, matches: matches.map(parseMatch) }
    return text === undefined ? parsed : { ...parsed, text }
  })
}

async function replace(value: unknown): Promise<ReplaceFileOutcome[]> {
  if (!isPlainObject(value)) throw new Error('Expected a replace request')
  const query = parseQuery(value.query)
  const { replacement, preserveCase } = value
  if (typeof replacement !== 'string' || replacement.length > MAX_TEXT) {
    throw new Error('Expected the replacement text')
  }
  if (typeof preserveCase !== 'boolean') throw new Error('Expected whether to preserve case')
  const files = parseReplaceFiles(value.files)
  const roots = (await fileRoots.current()).map((root) => root.path)
  const options = { query, replacement, preserveCase: preserveCase && !query.regex }
  const outcomes: ReplaceFileOutcome[] = []
  // One file at a time: two paths can lead to the same file.
  for (const file of files) {
    outcomes.push(
      file.text !== undefined && file.text.length > EDITOR_FILE_LIMITS.editable
        ? {
            path: file.path,
            status: 'failed',
            error: 'Its unsaved text is too large to replace in.'
          }
        : await replaceInFile(file, options, roots)
    )
  }
  return outcomes
}

/** Where to search: the chosen folders once each is known to be inside the workspace, or every root. */
async function searchPaths(scope: string[]): Promise<string[]> {
  const roots = (await fileRoots.current()).map((root) => root.path)
  if (scope.length === 0) return roots
  for (const path of scope) {
    if ((await resolveInsideRoots(path, roots)) === null) {
      throw new Error(`${path} is not inside the workspace`)
    }
  }
  return scope
}

export function registerSearchIpc(): void {
  const runs = new SearchRuns<WebContents>()

  handleTrusted(SEARCH_CHANNELS.start, async (event, id, value) => {
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error('Expected a search id')
    const query = parseQuery(value)
    const sender = event.sender
    if (!runs.knows(sender)) sender.once('destroyed', () => runs.forget(sender))
    const send = (message: SearchEvent): void => {
      if (!sender.isDestroyed()) sender.send(SEARCH_CHANNELS.event, message)
    }
    let excluded: string[] = []
    const scoped = Promise.all([searchPaths(query.scope), fileRoots.excludedPaths()]).then(
      ([found, folders]) => {
        // Find in Folder on an excluded folder (or one inside it) searches it all the same.
        excluded =
          query.scope.length === 0
            ? folders
            : folders.filter(
                (folder) => !found.some((path) => path === folder || isPathInside(path, folder))
              )
        return found
      }
    )
    await runs.start(sender, id, scoped, (paths, finished) => {
      if (paths.length === 0) {
        send({ id, kind: 'done', limited: false, error: null })
        return () => {}
      }
      return startRipgrep(
        query,
        paths,
        {
          results: (files) => send({ id, kind: 'results', files }),
          done: (limited, error) => {
            finished()
            send({ id, kind: 'done', limited, error })
          }
        },
        excluded
      )
    })
  })

  handleTrusted(SEARCH_CHANNELS.cancel, (event) => runs.cancel(event.sender))

  handleTrusted(SEARCH_CHANNELS.replace, (_event, request) => replace(request))
}
