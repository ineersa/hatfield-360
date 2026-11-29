import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, sep } from 'node:path'
import type { WebContents } from 'electron'
import type { HunkEditorNote, HunkNoteAdd, HunkShow } from '../../shared/source-control-api'
import { newLineForOld } from './hunk-line'
import { hunkSessionIn, runHunk, runHunkReporting } from './hunk-notes'
import {
  EDITOR_NOTE_AUTHOR,
  fileThreadsIn,
  hunkPatchIn,
  nearestHunkIn,
  reviewHasFile
} from './hunk-questions'
import { hunkTabsOf } from './hunk-terminal'

type HunkTab = ReturnType<typeof hunkTabsOf>[number]

/** The file as hunk names it in a tab's review: relative to its repository, with `/`; null outside it. */
async function fileIn(root: string, path: string): Promise<string | null> {
  try {
    const inside = relative(await realpath(root), await realpath(path))
    if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      return null
    return inside.split(sep).join('/')
  } catch {
    return null
  }
}

/** The window's hunk tabs whose repository holds the file, with its name there and the live session. */
async function sessionsFor(
  owner: WebContents,
  path: string,
  terminalIds: readonly string[]
): Promise<(HunkTab & { file: string; session: string })[]> {
  const tabs = await Promise.all(
    hunkTabsOf(owner, terminalIds).map(async (tab) => {
      const file = await fileIn(tab.root, path)
      const session = file === null ? null : await hunkSessionIn(tab.hunk, tab.pid)
      return file === null || session === null ? [] : [{ ...tab, file, session }]
    })
  )
  return tabs.flat()
}

/** Show in hunk: the first tab whose review has the file goes to `line`, or the file's nearest hunk. */
export async function showInHunk(
  owner: WebContents,
  path: string,
  line: number,
  terminalIds: readonly string[]
): Promise<HunkShow> {
  for (const tab of await sessionsFor(owner, path, terminalIds)) {
    const navigate = (...target: string[]) =>
      runHunkReporting(tab.hunk, [
        'session',
        'navigate',
        tab.session,
        '--file',
        tab.file,
        ...target
      ])
    if ((await navigate('--new-line', String(line))).ok)
      return { status: 'shown', terminalId: tab.terminalId }
    const review = await runHunk(tab.hunk, ['session', 'review', tab.session, '--json'])
    const nearest = review === null ? null : nearestHunkIn(review, tab.file, line)
    if (nearest !== null && (await navigate('--hunk', String(nearest + 1))).ok)
      return { status: 'shown', terminalId: tab.terminalId }
  }
  return { status: 'none', reason: `No open hunk tab reviews ${basename(path)}.` }
}

/** The notes on the file in each tab's session, at the lines they end on in the file as it is now. */
export async function hunkNotesInFile(
  owner: WebContents,
  path: string,
  terminalIds: readonly string[]
): Promise<HunkEditorNote[]> {
  const notes = await Promise.all(
    (await sessionsFor(owner, path, terminalIds)).map(async (tab) => {
      const listed = await runHunk(tab.hunk, [
        'session',
        'comment',
        'list',
        tab.session,
        '--type',
        'all',
        '--file',
        tab.file,
        '--json'
      ])
      const threads = listed === null ? null : fileThreadsIn(listed, tab.file)
      if (threads === null) return []
      // A note on a deleted line shows where that line was.
      const review = threads.some((thread) => thread.side === 'old')
        ? await runHunk(tab.hunk, ['session', 'review', tab.session, '--include-patch', '--json'])
        : null
      return threads.flatMap((thread): HunkEditorNote[] => {
        const patch =
          thread.side === 'old' && review !== null
            ? hunkPatchIn(review, { filePath: tab.file, hunkIndex: thread.hunkIndex })
            : null
        const line =
          thread.side === 'new'
            ? thread.line
            : patch === null
              ? null
              : newLineForOld(patch, thread.line)
        return line === null ? [] : [{ line, notes: thread.notes }]
      })
    })
  )
  return notes.flat()
}

/** The first tab whose review has its file in the diff; hunk takes notes only there. */
async function firstReviewing<Tab extends HunkTab & { file: string; session: string }>(
  tabs: Tab[]
): Promise<Tab | null> {
  for (const tab of tabs) {
    const review = await runHunk(tab.hunk, ['session', 'review', tab.session, '--json'])
    if (review !== null && reviewHasFile(review, tab.file)) return tab
  }
  return null
}

/** Add review note: into the first tab whose review has the file, on the last line, as the user's. */
export async function addHunkNote(
  owner: WebContents,
  path: string,
  lines: { from: number; to: number },
  text: string,
  terminalIds: readonly string[]
): Promise<HunkNoteAdd> {
  const tab = await firstReviewing(await sessionsFor(owner, path, terminalIds))
  if (tab === null) return { status: 'no-session' }
  // hunk anchors a note to one line: a selection's note says which lines it means.
  const summary = lines.from === lines.to ? text : `Lines ${lines.from}–${lines.to}: ${text}`
  const added = await runHunkReporting(tab.hunk, [
    'session',
    'comment',
    'add',
    tab.session,
    '--file',
    tab.file,
    '--new-line',
    String(lines.to),
    '--summary',
    summary,
    '--author',
    EDITOR_NOTE_AUTHOR,
    '--focus'
  ])
  return added.ok
    ? { status: 'added', terminalId: tab.terminalId }
    : { status: 'failed', reason: added.error }
}
