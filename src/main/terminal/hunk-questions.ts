import { join } from 'node:path'
import { isPlainObject } from '../../shared/plain-object'
import type { HunkPlace } from '../../shared/source-control-api'

/**
 * What the user wrote in a hunk thread since its last answer, for the agent to answer. A thread
 * is a note and the replies under it, by the user or an agent.
 */
export type HunkQuestion = {
  /** The user's latest note in the thread: the answer goes under it. */
  noteId: string
  filePath: string
  /** Where in the hunk; null for a note hunk keeps on the hunk as a whole. */
  side: 'new' | 'old' | null
  range: readonly [number, number] | null
  hunkIndex: number
  /** What is asked, without a leading `?`. */
  text: string
  /** The thread before it, oldest first. */
  earlier: readonly { by: 'user' | 'agent'; text: string }[]
}

/** Which hunk a question is in: a file and the hunk's place in it. */
type HunkAddress = Pick<HunkPlace, 'filePath' | 'hunkIndex'>

/** A note that is only `?` asks this. */
const EXPLAIN = 'Explain what this code does and why it is written this way.'

const parse = (json: string): unknown => {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

const rangeOf = (value: unknown): readonly [number, number] | null => {
  if (!Array.isArray(value) || value.length !== 2) return null
  const pair: unknown[] = value
  const start = pair[0]
  const end = pair[1]
  return typeof start === 'number' && typeof end === 'number' && start > 0 && end >= start
    ? [start, end]
    : null
}

/** One file of `hunk session review --json`, by its path as hunk shows it. */
function reviewFileIn(json: string, filePath: string): unknown {
  const value = parse(json)
  const review = isPlainObject(value) ? value['review'] : null
  const files: unknown[] =
    isPlainObject(review) && Array.isArray(review['files']) ? review['files'] : []
  return files.find((entry) => isPlainObject(entry) && entry['path'] === filePath)
}

/** The selected file and hunk of `hunk session get --json`; null when nothing is selected. */
export function selectedHunk(json: string): HunkPlace | null {
  const value = parse(json)
  const session = isPlainObject(value) ? value['session'] : null
  const snapshot = isPlainObject(session) ? session['snapshot'] : null
  const state = isPlainObject(snapshot) ? snapshot['state'] : null
  if (!isPlainObject(state)) return null
  const { selectedFilePath, selectedHunkIndex } = state
  if (
    typeof selectedFilePath !== 'string' ||
    typeof selectedHunkIndex !== 'number' ||
    !Number.isInteger(selectedHunkIndex) ||
    selectedHunkIndex < 0
  )
    return null
  const files: unknown[] =
    isPlainObject(session) && Array.isArray(session['files']) ? session['files'] : []
  const file = files.find((entry) => isPlainObject(entry) && entry['path'] === selectedFilePath)
  const hunkCount = isPlainObject(file) ? file['hunkCount'] : null
  return {
    filePath: selectedFilePath,
    hunkIndex: selectedHunkIndex,
    hunkCount: typeof hunkCount === 'number' && Number.isInteger(hunkCount) ? hunkCount : null,
    // A deletion has no new lines; hunk then reports an empty new range.
    lines: rangeOf(state['selectedHunkNewRange']) ?? rangeOf(state['selectedHunkOldRange'])
  }
}

type Note = Record<string, unknown> & { noteId: string; body: string; source: unknown }

/**
 * Who a note written in the editor is by: hunk takes it from the CLI as an agent's, so this marks
 * it as the user's, a question Ask Agent answers.
 */
export const EDITOR_NOTE_AUTHOR = 'You'

const byUser = (note: Note): boolean =>
  note.source === 'user' || (note.source === 'agent' && note['author'] === EDITOR_NOTE_AUTHOR)

/** A note's text as asked: a leading `?` dropped, and a bare `?` the request to explain. */
function asked(body: string): string {
  const text = body.trim()
  const question = text.startsWith('?') ? text.slice(1).trim() : text
  return question === '' ? EXPLAIN : question
}

/** The note a reply chain starts at (hunk links a reply to the note right above it). */
function rootOf(note: Note, byId: ReadonlyMap<string, Note>): Note {
  let current = note
  for (let depth = 0; depth < byId.size; depth++) {
    const parent = current['parentId']
    const next = typeof parent === 'string' ? byId.get(parent) : undefined
    if (next === undefined) return current
    current = next
  }
  return current
}

/**
 * The threads of `hunk session comment list --type all --json` whose first note `keep` takes, by
 * that note, each oldest first; null when `json` isn't that list.
 */
function threadsIn(json: string, keep: (root: Note) => boolean): Map<Note, Note[]> | null {
  const value = parse(json)
  if (!isPlainObject(value) || !Array.isArray(value['comments'])) return null
  const listed: unknown[] = value['comments']
  const notes = listed.filter(
    (note): note is Note =>
      isPlainObject(note) && typeof note['noteId'] === 'string' && typeof note['body'] === 'string'
  )
  if (notes.length !== listed.length) return null
  const byId = new Map(notes.map((note) => [note.noteId, note]))
  const threads = new Map<Note, Note[]>()
  for (const note of notes) {
    const root = rootOf(note, byId)
    if (keep(root)) threads.set(root, [...(threads.get(root) ?? []), note])
  }
  return threads
}

/** One thread of a file's notes, where it starts in the diff and what was written, in order. */
export type FileThread = {
  hunkIndex: number
  side: 'new' | 'old'
  line: number
  notes: { by: 'user' | 'agent'; author: string | null; text: string }[]
}

/** The threads on `filePath` in `hunk session comment list --type all --json`; null when it isn't that list. */
export function fileThreadsIn(json: string, filePath: string): FileThread[] | null {
  const threads = threadsIn(json, (root) => root['filePath'] === filePath)
  if (threads === null) return null
  return [...threads].flatMap(([root, notes]): FileThread[] => {
    const hunkIndex = root['hunkIndex']
    if (typeof hunkIndex !== 'number') return []
    const newRange = rangeOf(root['newRange'])
    const oldRange = rangeOf(root['oldRange'])
    // A note on a range shows where the range ends, as its text is about all of it.
    const place = newRange
      ? { side: 'new' as const, line: newRange[1] }
      : oldRange
        ? { side: 'old' as const, line: oldRange[1] }
        : null
    if (place === null) return []
    return [
      {
        hunkIndex,
        ...place,
        notes: notes.map((note) => ({
          by: byUser(note) ? ('user' as const) : ('agent' as const),
          author: typeof note['author'] === 'string' ? note['author'] : null,
          text: note.body.trim()
        }))
      }
    ]
  })
}

/**
 * The threads in one hunk of `hunk session comment list --json` that the user wrote in, in the
 * list's order: what they asked since the last answer, or that the latest entry is an answer.
 * Null when it isn't that list.
 */
function questionNotesIn(
  json: string,
  hunk: HunkAddress
): { question: HunkQuestion | null; answered: boolean }[] | null {
  const threads = threadsIn(
    json,
    (root) => root['filePath'] === hunk.filePath && root['hunkIndex'] === hunk.hunkIndex
  )
  if (threads === null) return null
  type Thread = { question: HunkQuestion | null; answered: boolean }
  return [...threads].flatMap(([root, thread]): Thread[] => {
    if (!thread.some(byUser)) return []
    const lastAnswer = thread.findLastIndex((note) => !byUser(note))
    const open = thread.slice(lastAnswer + 1)
    const latest = open.at(-1)
    if (latest === undefined) return [{ question: null, answered: true }]
    const newRange = rangeOf(root['newRange'])
    const oldRange = rangeOf(root['oldRange'])
    return [
      {
        question: {
          noteId: latest.noteId,
          filePath: hunk.filePath,
          side: newRange ? 'new' : oldRange ? 'old' : null,
          range: newRange ?? oldRange,
          hunkIndex: hunk.hunkIndex,
          text: open.map((note) => asked(note.body)).join('\n'),
          earlier: thread.slice(0, lastAnswer + 1).map((note) => ({
            by: byUser(note) ? 'user' : 'agent',
            text: note.body.trim()
          }))
        },
        answered: false
      }
    ]
  })
}

/** The questions in one hunk with no answer yet; null when `json` isn't hunk's note list. */
export function questionsIn(json: string, hunk: HunkAddress): HunkQuestion[] | null {
  const notes = questionNotesIn(json, hunk)
  return notes === null ? null : notes.flatMap((note) => (note.question ? [note.question] : []))
}

/** How many questions in one hunk have an answer. */
export const answeredQuestionsIn = (json: string, hunk: HunkAddress): number =>
  questionNotesIn(json, hunk)?.filter((note) => note.answered).length ?? 0

const where = (root: string, question: HunkQuestion): string => {
  const file = join(root, question.filePath)
  if (question.range === null)
    return `${file}, the diff's hunk ${question.hunkIndex + 1} as a whole`
  const [start, end] = question.range
  const lines = start === end ? `line ${start}` : `lines ${start}-${end}`
  return question.side === 'old'
    ? `${file}, ${lines} of the old version (removed or changed by the diff)`
    : `${file}, ${lines}`
}

/**
 * One hunk's diff text, from `hunk session review --include-patch --json`: its `@@` line and
 * body in the file's patch. Null when the review doesn't have it.
 */
export function hunkPatchIn(json: string, hunk: HunkAddress): string | null {
  const file = reviewFileIn(json, hunk.filePath)
  const patch = isPlainObject(file) ? file['patch'] : null
  if (typeof patch !== 'string') return null
  const hunks = patch.split(/^(?=@@ )/m).slice(1)
  return hunks[hunk.hunkIndex]?.trimEnd() ?? null
}

/** Whether `hunk session review --json` has `filePath` in its diff. */
export const reviewHasFile = (json: string, filePath: string): boolean =>
  reviewFileIn(json, filePath) !== undefined

/**
 * The index of the hunk nearest `line` (a new-side line) in `filePath` of `hunk session review
 * --json`: the one holding it, or the closest; null when the review doesn't have the file.
 */
export function nearestHunkIn(json: string, filePath: string, line: number): number | null {
  const file = reviewFileIn(json, filePath)
  const hunks: unknown[] = isPlainObject(file) && Array.isArray(file['hunks']) ? file['hunks'] : []
  let nearest: { index: number; distance: number } | null = null
  for (const hunk of hunks) {
    if (!isPlainObject(hunk) || typeof hunk['index'] !== 'number') continue
    // A deletion has no new lines; hunk then reports an empty new range.
    const [start, end] = rangeOf(hunk['newRange']) ?? rangeOf(hunk['oldRange']) ?? [0, 0]
    const distance = line < start ? start - line : line > end ? line - end : 0
    if (nearest === null || distance < nearest.distance)
      nearest = { index: hunk['index'], distance }
  }
  return nearest?.index ?? null
}

/** A thread entry's later lines, under its `- Me:` / `- Answer:` start. */
const indent = (text: string) => text.replaceAll('\n', '\n     ')

const ANSWERS_START = '<!-- answers -->'
const ANSWERS_END = '<!-- /answers -->'

/** Who the answers are by, in hunk. */
export const ANSWER_AUTHOR = 'Hatfield'

/**
 * The agent's prompt: the questions, where they are in the repository at `root` (named in full),
 * and how to hand the answers back. The app posts them in hunk; the agent only reads.
 */
export function answersPrompt(
  root: string,
  questions: readonly HunkQuestion[],
  patch: string | null
): string {
  const items = questions.map((question, index) =>
    [
      `${index + 1}. ${where(root, question)} (id ${question.noteId}):`,
      ...(question.earlier.length === 0
        ? []
        : [
            '   Earlier in this thread:',
            ...question.earlier.map(
              (note) => `   - ${note.by === 'user' ? 'Me' : 'Answer'}: ${indent(note.text)}`
            ),
            '   Now:'
          ]),
      `   ${question.text.replaceAll('\n', '\n   ')}`
    ].join('\n')
  )
  const shape = Object.fromEntries(questions.map((question) => [question.noteId, '<your answer>']))
  return [
    `I'm reviewing a diff of the repository ${root} and left notes on it: questions, or remarks to respond to. Answer each one. Read the code to answer; don't change any files.`,
    "The diff may be of an older commit, another branch or a stash rather than the files as they are now: answer about the diff, and read today's files only for context.",
    '',
    'Questions:',
    ...items,
    '',
    ...(patch === null
      ? []
      : ['The diff of the hunk they are on:', '', '```diff', patch, '```', '']),
    'Keep each answer to a few sentences of plain text. End your reply with every answer, by question id, as JSON between these lines:',
    '',
    ANSWERS_START,
    JSON.stringify(shape, null, 2),
    ANSWERS_END
  ].join('\n')
}

/**
 * The answers in the agent's reply, by the question each answers; only questions that were asked,
 * with some text. Empty when the reply holds none.
 */
export function answersIn(
  reply: string,
  questions: readonly HunkQuestion[]
): { replyTo: string; summary: string }[] {
  const start = reply.lastIndexOf(ANSWERS_START)
  const end = reply.lastIndexOf(ANSWERS_END)
  if (start === -1 || end < start) return []
  const value = parse(reply.slice(start + ANSWERS_START.length, end))
  if (!isPlainObject(value)) return []
  return questions.flatMap(({ noteId }) => {
    const answer = value[noteId]
    return typeof answer === 'string' && answer.trim() !== ''
      ? [{ replyTo: noteId, summary: answer.trim() }]
      : []
  })
}
