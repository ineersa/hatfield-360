import { describe, expect, it } from 'vitest'
import {
  answeredQuestionsIn,
  answersIn,
  answersPrompt,
  hunkPatchIn,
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
const LISTED = JSON.stringify({
  comments: [
    note({ noteId: 'user:1', body: '? why not a Map here' }),
    note({ noteId: 'user:2', body: '  ?', oldRange: [3, 4], newRange: undefined }),
    note({ noteId: 'user:3', body: 'rename this' }),
    note({ noteId: 'user:4', body: 'is this right? not sure' }),
    note({ noteId: 'user:5', body: '? already answered' }),
    note({
      noteId: 'mcp:a:0',
      parentId: 'user:5',
      source: 'agent',
      body: 'Yes.',
      author: 'Hatfield chat',
      editable: false
    }),
    note({ noteId: 'user:6', parentId: 'mcp:x:0', body: '? a reply, not a question' }),
    note({ noteId: 'mcp:b:0', source: 'agent', body: '? an agent note' }),
    note({ noteId: 'user:7', body: '? in another hunk', hunkIndex: 1 }),
    note({ noteId: 'user:8', body: '? in another file', filePath: 'b.txt' }),
    note({ noteId: 'user:9', body: '? why a Map', newRange: undefined }),
    note({ noteId: 'user:10', parentId: 'user:9', body: 'I mean, vs. an object' }),
    note({ noteId: 'user:11', body: 'Why is this added here? ' })
  ]
})

describe('questionsIn', () => {
  it("picks the user's unanswered notes in the selected hunk", () => {
    expect(questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 })).toEqual([
      {
        noteId: 'user:1',
        filePath: 'a.txt',
        side: 'new',
        range: [2, 2],
        hunkIndex: 0,
        text: 'why not a Map here'
      },
      {
        noteId: 'user:2',
        filePath: 'a.txt',
        side: 'old',
        range: [3, 4],
        hunkIndex: 0,
        text: 'Explain what this code does and why it is written this way.'
      },
      // Any note is asked, `?` or not.
      {
        noteId: 'user:3',
        filePath: 'a.txt',
        side: 'new',
        range: [2, 2],
        hunkIndex: 0,
        text: 'rename this'
      },
      {
        noteId: 'user:4',
        filePath: 'a.txt',
        side: 'new',
        range: [2, 2],
        hunkIndex: 0,
        text: 'is this right? not sure'
      },
      // On the hunk as a whole, and followed up by the user: still unanswered.
      {
        noteId: 'user:9',
        filePath: 'a.txt',
        side: null,
        range: null,
        hunkIndex: 0,
        text: 'why a Map'
      },
      {
        noteId: 'user:11',
        filePath: 'a.txt',
        side: 'new',
        range: [2, 2],
        hunkIndex: 0,
        text: 'Why is this added here?'
      }
    ])
    expect(questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 1 })?.map((q) => q.noteId)).toEqual([
      'user:7'
    ])
    expect(questionsIn('No live comments.', { filePath: 'a.txt', hunkIndex: 0 })).toBe(null)
    // user:5 has an agent's answer; user:9's follow-up is the user's own.
    expect(answeredQuestionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 })).toBe(1)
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
  it('names each question with its full place and id, and the block to answer in', () => {
    const questions = questionsIn(LISTED, { filePath: 'a.txt', hunkIndex: 0 }) ?? []
    const prompt = answersPrompt('/work/repo', questions, '@@ -1,3 +1,3 @@\n a\n-b\n+B')
    expect(prompt).toContain('the repository /work/repo')
    expect(prompt).toContain('1. /work/repo/a.txt, line 2 (id user:1):\n   why not a Map here')
    expect(prompt).toContain('2. /work/repo/a.txt, lines 3-4 of the old version')
    expect(prompt).toContain('3. /work/repo/a.txt, line 2 (id user:3):\n   rename this')
    expect(prompt).toContain("5. /work/repo/a.txt, the diff's hunk 1 as a whole (id user:9)")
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
