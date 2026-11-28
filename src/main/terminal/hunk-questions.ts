import { dirname, join } from 'node:path'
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
 * The unanswered questions in one hunk of `hunk session comment list --json`, in the list's order:
 * the user's own notes (not replies) whose text starts or ends with `?`, with no answer under them yet (a
 * reply of the user's own isn't one). Null when it isn't that list.
 */
export function questionsIn(json: string, hunk: HunkAddress): HunkQuestion[] | null {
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
  const questions: HunkQuestion[] = []
  for (const note of notes) {
    const { noteId, parentId, source, filePath, hunkIndex, body } = note
    if (
      typeof noteId !== 'string' ||
      source !== 'user' ||
      parentId !== undefined ||
      filePath !== hunk.filePath ||
      hunkIndex !== hunk.hunkIndex ||
      typeof body !== 'string' ||
      answered.has(noteId)
    )
      continue
    const asked = body.trim()
    if (!asked.startsWith('?') && !asked.endsWith('?')) continue
    const newRange = rangeOf(note['newRange'])
    const oldRange = rangeOf(note['oldRange'])
    const text = asked.startsWith('?') ? asked.slice(1).trim() : asked
    questions.push({
      noteId,
      filePath,
      side: newRange ? 'new' : oldRange ? 'old' : null,
      range: newRange ?? oldRange,
      hunkIndex: hunk.hunkIndex,
      text: text === '' ? EXPLAIN : text
    })
  }
  return questions
}

/** `text` as one word for a POSIX shell. */
const shellWord = (text: string): string =>
  /^[\w./@%+=:,-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`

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
 * The chat's first message: the questions, where they are in the repository at `root` (named in
 * full, as the chat may run in another workspace folder), and the one command that posts the
 * answers back as replies under them in hunk. `hunk` is the executable Hatfield found, as the
 * chat's PATH may not have it, nor the Node an npm install of hunk runs on beside it.
 */
export function askPrompt(
  hunk: string,
  session: string,
  root: string,
  questions: readonly HunkQuestion[]
): string {
  const command = `PATH=${shellWord(dirname(hunk))}:"$PATH" ${shellWord(hunk)} session`
  const id = shellWord(session)
  const items = questions.map(
    (question, index) =>
      `${index + 1}. ${where(root, question)} (note ${question.noteId}):\n   ${question.text.replaceAll('\n', '\n   ')}`
  )
  const replies = questions.map((question) => ({
    replyTo: question.noteId,
    summary: '<your answer>',
    author: 'Hatfield chat'
  }))
  return [
    `I'm reviewing a diff of the repository ${root} in hunk (session ${session}) and left questions on it. Answer each one. Read the code to answer; don't change any files.`,
    '',
    'Questions:',
    ...items,
    '',
    `To see the diff around them: ${command} review ${id} --include-notes --json`,
    '',
    'Then post every answer in one call, as replies under the questions in hunk:',
    '',
    `${command} comment apply ${id} --stdin <<'ANSWERS'`,
    JSON.stringify({ comments: replies }, null, 2),
    'ANSWERS',
    '',
    'Keep each answer to a few sentences, and reply here with a short summary too.'
  ].join('\n')
}
