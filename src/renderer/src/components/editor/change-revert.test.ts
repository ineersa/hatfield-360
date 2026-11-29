import { describe, expect, it } from 'vitest'
import { revertEdit, type LineChange } from './change-revert'

/** `current` after the edit, as the editor would apply it (columns are 1-based, end exclusive). */
function reverted(original: string, current: string, change: LineChange): string {
  const lines = current.split('\n')
  const { range, text } = revertEdit(original.split('\n'), lines, change, '\n')
  const offset = (line: number, column: number): number =>
    lines.slice(0, line - 1).reduce((sum, each) => sum + each.length + 1, 0) + column - 1
  return (
    current.slice(0, offset(range.startLineNumber, range.startColumn)) +
    text +
    current.slice(offset(range.endLineNumber, range.endColumn))
  )
}

const change = (
  originalStartLineNumber: number,
  originalEndLineNumber: number,
  modifiedStartLineNumber: number,
  modifiedEndLineNumber: number
): LineChange => ({
  originalStartLineNumber,
  originalEndLineNumber,
  modifiedStartLineNumber,
  modifiedEndLineNumber
})

describe('revertEdit', () => {
  it('puts changed lines back', () => {
    expect(reverted('a\nb\nc\nd', 'a\nB\nB2\nd', change(2, 3, 2, 3))).toBe('a\nb\nc\nd')
  })

  it('brings deleted lines back after the line before them, or at the top', () => {
    expect(reverted('a\nb\nc\nd', 'a\nd', change(2, 3, 1, 0))).toBe('a\nb\nc\nd')
    expect(reverted('a\nb\nc', 'c', change(1, 2, 0, 0))).toBe('a\nb\nc')
  })

  it('removes added lines in the middle, at the end and as the whole file', () => {
    expect(reverted('a\nd', 'a\nb\nc\nd', change(1, 0, 2, 3))).toBe('a\nd')
    expect(reverted('a\nb', 'a\nb\nc\nd', change(2, 0, 3, 4))).toBe('a\nb')
    expect(reverted('', 'x\ny', change(0, 0, 1, 2))).toBe('')
  })
})
