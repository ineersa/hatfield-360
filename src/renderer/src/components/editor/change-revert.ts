/** One changed block as VS Code's quick diff reports it: an end line of 0 means that side is empty. */
export type LineChange = {
  originalStartLineNumber: number
  originalEndLineNumber: number
  modifiedStartLineNumber: number
  modifiedEndLineNumber: number
}

type Range = {
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
}

const endOf = (lines: readonly string[], line: number): number => (lines[line - 1] ?? '').length + 1
const at = (line: number, column: number): Range => ({
  startLineNumber: line,
  startColumn: column,
  endLineNumber: line,
  endColumn: column
})

/** The edit to `current` (the editor's lines) that puts `change` back as `original` had it. */
export function revertEdit(
  original: readonly string[],
  current: readonly string[],
  change: LineChange,
  eol: string
): { range: Range; text: string } {
  const before =
    change.originalEndLineNumber === 0
      ? []
      : original.slice(change.originalStartLineNumber - 1, change.originalEndLineNumber)
  const start = change.modifiedStartLineNumber
  const end = change.modifiedEndLineNumber
  // Lines deleted after `start` (0: before the first line) come back.
  if (end === 0) {
    return start === 0
      ? { range: at(1, 1), text: before.join(eol) + eol }
      : { range: at(start, endOf(current, start)), text: eol + before.join(eol) }
  }
  // Added lines go, with the line break that joined them to the rest.
  if (before.length === 0) {
    if (end < current.length)
      return {
        range: { startLineNumber: start, startColumn: 1, endLineNumber: end + 1, endColumn: 1 },
        text: ''
      }
    if (start > 1)
      return {
        range: {
          startLineNumber: start - 1,
          startColumn: endOf(current, start - 1),
          endLineNumber: end,
          endColumn: endOf(current, end)
        },
        text: ''
      }
  }
  return {
    range: {
      startLineNumber: start,
      startColumn: 1,
      endLineNumber: end,
      endColumn: endOf(current, end)
    },
    text: before.join(eol)
  }
}
