import { describe, expect, it } from 'vitest'
import {
  answeredQuestionsIn,
  answersIn,
  answersPrompt,
  EDITOR_NOTE_AUTHOR,
  fileThreadsIn,
  hunkPatchIn,
  nearestHunkIn,
  questionsIn,
  selectedHunk
} from './hunk-questions'

// Shaped as hunk 0.25.0 lists notes (`session comment list --type all --json`): the user's notes
// typed with `c`, a reply with `parentId`, an agent's note.
const note = (fields: Record<string, unknown>) => ({
  noteId: 'user:1795830642118-1',
  source: 'user',
  filePath: 'a.txt',
  hunkIndex: 0,
  newRange: [2, 2],
  body: 'why uppercase?',
  author: 'user',
  createdAt: '2026-11-28T01:50:42.118Z',
  editable: true,
  ...fields
})
const agent = (fields: Record<string, unknown>) =>
  note({ source: 'agent', author: 'Hatfield', editable: false, ...fields })

// A reply's `parentId` is the note right above it, as hunk 0.25.0 chains a thread.
const LISTED = JSON.stringify({
  comments: [
    note({ noteId: 'user:1', body: '? why not a Map here' }),
    note({ noteId: 'user:2', body: '  ?', oldRange: [3, 4], newRange: undefined }),
    note({ noteId: 'user:3', body: 'rename this' }),
    note({ noteId: 'user:4', body: 'is this right? not sure' }),
    note({ noteId: 'user:5', body: '? already answered' }),
    agent({ noteId: 'mcp:a:0', parentId: 'user:5', body: 'Yes.' }),
    note({ noteId: 'user:6', body: 'what this change does' }),
    agent({ noteId: 'mcp:b:0', parentId: 'user:6', body: 'It returns a dict now.' }),
    note({ noteId: 'user:7', parentId: 'mcp:b:0', body: "so from string it's dict now?" }),
    agent({ noteId: 'mcp:c:0', body: 'Consider a Set here.', author: 'reviewer' }),
    note({ noteId: 'user:8', parentId: 'mcp:c:0', body: 'Why a Set?' }),
    agent({ noteId: 'mcp:d:0', body: 'An agent note nobody answered.' }),
    note({ noteId: 'user:9', body: '? in another hunk', hunkIndex: 1 }),
    note({ noteId: 'user:10', body: '? in another file', filePath: 'b.txt' }),
    note({ noteId: 'user:11', body: '? why a Map', newRange: undefined }),
    note({ noteId: 'user:12', parentId: 'user:11', body: 'I mean, vs. an object' })
  ]
})

const asked = (fields: Record<string, unknown>) => ({
  filePath: 'a.txt',
  side: 'new',
  range: [2, 2],
  hunkIndex: 0,
  earlier: [],
  ...fields
})

describe('questionsIn', () => {
  it('asks every thread in the hunk whose latest entry is the user’s', () => {
    expect(questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 })).toEqual([
      asked({ noteId: 'user:1', text: 'why not a Map here' }),
      asked({
        noteId: 'user:2',
        side: 'old',
        range: [3, 4],
        text: 'Explain what this code does and why it is written this way.'
      }),
      asked({ noteId: 'user:3', text: 'rename this' }),
      asked({ noteId: 'user:4', text: 'is this right? not sure' }),
      // A follow-up under an answer: asked with the thread so far, answered under the follow-up.
      asked({
        noteId: 'user:7',
        text: "so from string it's dict now?",
        earlier: [
          { by: 'user', text: 'what this change does' },
          { by: 'agent', text: 'It returns a dict now.' }
        ]
      }),
      // The user's reply to an agent's own note.
      asked({
        noteId: 'user:8',
        text: 'Why a Set?',
        earlier: [{ by: 'agent', text: 'Consider a Set here.' }]
      }),
      // On the hunk as a whole, followed up before any answer: both asked together.
      asked({
        noteId: 'user:12',
        side: null,
        range: null,
        text: 'why a Map\nI mean, vs. an object'
      })
    ])
    expect(questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 1 })?.map((q) => q.noteId)).toEqual([
      'user:9'
    ])
    expect(questionsIn('No live comments.', { filePath: 'a.txt', hunkIndex: 0 })).toBe(null)
    // user:5's thread ends in an answer; the agent notes alone aren't the user's threads.
    expect(answeredQuestionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 })).toBe(1)
  })
})

describe('notes added from the editor', () => {
  // hunk lists a note added with `comment add` as an agent's, by the author it was given.
  const listed = JSON.stringify({
    comments: [
      agent({ noteId: 'mcp:e:0', author: EDITOR_NOTE_AUTHOR, body: '? why from the editor' }),
      agent({ noteId: 'mcp:f:0', author: EDITOR_NOTE_AUTHOR, body: 'answered one' }),
      agent({ noteId: 'mcp:g:0', parentId: 'mcp:f:0', body: 'An answer.' })
    ]
  })

  it('are the user’s questions, answered like those typed in hunk', () => {
    expect(questionsIn(listed, { filePath: 'a.txt', hunkIndex: 0 })).toEqual([
      asked({ noteId: 'mcp:e:0', text: 'why from the editor' })
    ])
    expect(answeredQuestionsIn(listed, { filePath: 'a.txt', hunkIndex: 0 })).toBe(1)
  })
})

describe('fileThreadsIn', () => {
  it('lists the file’s threads where their range ends, each note with who wrote it', () => {
    const threads = fileThreadsIn(LISTED, 'a.txt') ?? []
    expect(threads.find((thread) => thread.notes[0]?.text === 'what this change does')).toEqual({
      hunkIndex: 0,
      side: 'new',
      line: 2,
      notes: [
        { by: 'user', author: 'user', text: 'what this change does' },
        { by: 'agent', author: 'Hatfield', text: 'It returns a dict now.' },
        { by: 'user', author: 'user', text: "so from string it's dict now?" }
      ]
    })
    expect(threads.find((thread) => thread.side === 'old')).toMatchObject({ line: 4 })
    expect(threads.some((thread) => thread.hunkIndex === 1)).toBe(true)
    // On the hunk as a whole: no line to show it at.
    expect(threads.some((thread) => thread.notes[0]?.text === '? why a Map')).toBe(false)
    expect(fileThreadsIn(LISTED, 'b.txt')?.map((thread) => thread.notes[0]?.text)).toEqual([
      '? in another file'
    ])
    expect(fileThreadsIn('No live comments.', 'a.txt')).toBe(null)
  })
})

describe('nearestHunkIn', () => {
  // Trimmed from hunk 0.25.0's `session review --json`: a change at 2–8, a deletion after 26.
  const review = JSON.stringify({
    review: {
      files: [
        {
          path: 'f.txt',
          hunks: [
            { index: 0, oldRange: [2, 8], newRange: [2, 8] },
            { index: 1, oldRange: [27, 33], newRange: [27, 32] }
          ]
        }
      ]
    }
  })

  it('finds the hunk holding a line, or the closest one', () => {
    expect(nearestHunkIn(review, 'f.txt', 5)).toBe(0)
    expect(nearestHunkIn(review, 'f.txt', 12)).toBe(0)
    expect(nearestHunkIn(review, 'f.txt', 20)).toBe(1)
    expect(nearestHunkIn(review, 'f.txt', 40)).toBe(1)
    expect(nearestHunkIn(review, 'g.txt', 5)).toBe(null)
  })
})

describe('selectedHunk', () => {
  it('reads the selection from `hunk session get --json`', () => {
    // Trimmed from hunk 0.25.0.
    const got =
      '{"session":{"sessionId":"666e89f5-c7f4-4fd3-82ee-ec7e63ab0dd1","pid":2830050,"files":[{"id":"/r:0:a.txt","path":"a.txt","additions":2,"deletions":1,"hunkCount":1}],"snapshot":{"updatedAt":"2026-11-28T03:04:52.341Z","state":{"selectedFileId":"/r:0:a.txt","selectedFilePath":"a.txt","selectedHunkIndex":0,"selectedHunkOldRange":[1,3],"selectedHunkNewRange":[1,4]}}}}'
    expect(selectedHunk(got)).toEqual({
      filePath: 'a.txt',
      hunkIndex: 0,
      hunkCount: 1,
      lines: [1, 4]
    })
    const deletion = got.replace('"selectedHunkNewRange":[1,4]', '"selectedHunkNewRange":[1,0]')
    expect(selectedHunk(deletion)?.lines).toEqual([1, 3])
    expect(selectedHunk('{"session":{"snapshot":{"state":{"selectedHunkIndex":0}}}}')).toBe(null)
  })
})

describe('answersPrompt', () => {
  it('names each question with its full place, id and thread so far, and the block to answer in', () => {
    const questions = questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 }) ?? []
    const prompt = answersPrompt('/work/repo', questions, '@@ -1,3 +1,3 @@\n a\n-b\n+B')
    expect(prompt).toContain('the repository /work/repo')
    expect(prompt).toContain('1. /work/repo/a.txt, line 2 (id user:1):\n   why not a Map here')
    expect(prompt).toContain('2. /work/repo/a.txt, lines 3-4 of the old version')
    expect(prompt).toContain('3. /work/repo/a.txt, line 2 (id user:3):\n   rename this')
    expect(prompt).toContain("7. /work/repo/a.txt, the diff's hunk 1 as a whole (id user:12)")
    expect(prompt).toContain(
      "5. /work/repo/a.txt, line 2 (id user:7):\n   Earlier in this thread:\n   - Me: what this change does\n   - Answer: It returns a dict now.\n   Now:\n   so from string it's dict now?"
    )
    expect(prompt).toContain('answer about the diff')
    expect(prompt).toContain('"user:2": "<your answer>"')
    expect(prompt).toContain("don't change any files")
    expect(prompt).toContain('```diff\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n```')
    expect(answersPrompt('/work/repo', questions, null)).not.toContain('```diff')
  })
})

describe('hunkPatchIn', () => {
  it("cuts one hunk out of its file's patch", () => {
    // Trimmed from hunk 0.25.0's `session review --include-patch --json`.
    const patch =
      'diff --git a/f.txt b/f.txt\nindex de98044..7be73ce 100644\n--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -9,2 +9,2 @@ fn\n-x\n+y\n'
    const review = JSON.stringify({
      review: { files: [{ path: 'f.txt', hunkCount: 2, patch }] }
    })
    expect(hunkPatchIn(review, { filePath: 'f.txt', hunkIndex: 0 })).toBe(
      '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c'
    )
    expect(hunkPatchIn(review, { filePath: 'f.txt', hunkIndex: 1 })).toBe(
      '@@ -9,2 +9,2 @@ fn\n-x\n+y'
    )
    expect(hunkPatchIn(review, { filePath: 'f.txt', hunkIndex: 2 })).toBe(null)
    expect(hunkPatchIn(review, { filePath: 'g.txt', hunkIndex: 0 })).toBe(null)
  })
})

describe('answersIn', () => {
  it("reads the last answers block, keeping only asked questions' answers with text", () => {
    const questions = questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 }) ?? []
    const reply = [
      'The example <!-- answers -->{"user:1": "not this"}<!-- /answers --> in my notes.',
      'Here they are:',
      '<!-- answers -->',
      '{"user:1": " A Map keeps insertion order. ", "user:2": "", "user:5": "not asked", "user:9": 4}',
      '<!-- /answers -->'
    ].join('\n')
    expect(answersIn(reply, questions)).toEqual([
      { replyTo: 'user:1', summary: 'A Map keeps insertion order.' }
    ])
    expect(answersIn('No block at all.', questions)).toEqual([])
    expect(answersIn('<!-- answers -->not json<!-- /answers -->', questions)).toEqual([])
  })
})
