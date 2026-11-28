import { join } from 'node:path'
import { isPlainObject } from '../../shared/plain-object'
import type { HunkPlace } from '../../shared/source-control-api'

/** A question the user left in hunk: a note of theirs starting or ending with `?`, not answered yet. */
export type HunkQuestion = {
  noteId: string
  filePath: string
  /** Where in the hunk; null for a note hunk keeps on the hunk as a whole. */
  side: 'new' | 'old' | null
  range: readonly [number, number] | null
  hunkIndex: number
  /** What is asked, without the `?`. */
  text: string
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

/**
 * The questions in one hunk of `hunk session comment list --json`, in the list's order: the user's
 * own notes (not replies) whose text starts or ends with `?`, and whether one has an answer under
 * it (a reply of the user's own isn't one). Null when it isn't that list.
 */
function questionNotesIn(
  json: string,
  hunk: HunkAddress
): { question: HunkQuestion; answered: boolean }[] | null {
  const value = parse(json)
  if (!isPlainObject(value) || !Array.isArray(value['comments'])) return null
  const listed: unknown[] = value['comments']
  const notes = listed.filter(isPlainObject)
  if (notes.length !== listed.length) return null
  const answered = new Set(
    notes
      .filter((note) => note['source'] !== 'user')
      .map((note) => note['parentId'])
      .filter((id) => typeof id === 'string')
  )
  const questions: { question: HunkQuestion; answered: boolean }[] = []
  for (const note of notes) {
    const { noteId, parentId, source, filePath, hunkIndex, body } = note
    if (
      typeof noteId !== 'string' ||
      source !== 'user' ||
      parentId !== undefined ||
      filePath !== hunk.filePath ||
      hunkIndex !== hunk.hunkIndex ||
      typeof body !== 'string'
    )
      continue
    const asked = body.trim()
    if (!asked.startsWith('?') && !asked.endsWith('?')) continue
    const newRange = rangeOf(note['newRange'])
    const oldRange = rangeOf(note['oldRange'])
    const text = asked.startsWith('?') ? asked.slice(1).trim() : asked
    questions.push({
      question: {
        noteId,
        filePath,
        side: newRange ? 'new' : oldRange ? 'old' : null,
        range: newRange ?? oldRange,
        hunkIndex: hunk.hunkIndex,
        text: text === '' ? EXPLAIN : text
      },
      answered: answered.has(noteId)
    })
  }
  return questions
}

/** The questions in one hunk with no answer yet; null when `json` isn't hunk's note list. */
export function questionsIn(json: string, hunk: HunkAddress): HunkQuestion[] | null {
  const notes = questionNotesIn(json, hunk)
  return notes === null ? null : notes.filter((note) => !note.answered).map((note) => note.question)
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
  const value = parse(json)
  const review = isPlainObject(value) ? value['review'] : null
  const files: unknown[] =
    isPlainObject(review) && Array.isArray(review['files']) ? review['files'] : []
  const file = files.find((entry) => isPlainObject(entry) && entry['path'] === hunk.filePath)
  const patch = isPlainObject(file) ? file['patch'] : null
  if (typeof patch !== 'string') return null
  const hunks = patch.split(/^(?=@@ )/m).slice(1)
  return hunks[hunk.hunkIndex]?.trimEnd() ?? null
}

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
  const items = questions.map(
    (question, index) =>
      `${index + 1}. ${where(root, question)} (id ${question.noteId}):\n   ${question.text.replaceAll('\n', '\n   ')}`
  )
  const shape = Object.fromEntries(questions.map((question) => [question.noteId, '<your answer>']))
  return [
    `I'm reviewing a diff of the repository ${root} and left questions on it. Answer each one. Read the code to answer; don't change any files.`,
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
