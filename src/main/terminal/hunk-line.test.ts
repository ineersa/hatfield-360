import { describe, expect, it } from 'vitest'
import { newLineForOld } from './hunk-line'

// one two three four five → one TWO three five six
const HUNK = [
  '@@ -1,5 +1,5 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '-four',
  ' five',
  '+six',
  '\\ No newline at end of file'
].join('\n')

describe('newLineForOld', () => {
  it('follows a kept line to where it is now', () => {
    expect(newLineForOld(HUNK, 1)).toBe(1)
    expect(newLineForOld(HUNK, 3)).toBe(3)
    expect(newLineForOld(HUNK, 5)).toBe(4)
  })

  it('puts a deleted line where the lines after it now start', () => {
    expect(newLineForOld(HUNK, 2)).toBe(2)
    expect(newLineForOld(HUNK, 4)).toBe(4)
  })

  it('starts a deleted file at its first line, and knows lines the hunk leaves out', () => {
    expect(newLineForOld('@@ -1,2 +0,0 @@\n-a\n-b', 2)).toBe(1)
    expect(newLineForOld(HUNK, 9)).toBeNull()
    expect(newLineForOld('not a hunk', 1)).toBeNull()
  })
})
