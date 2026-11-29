const HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/**
 * The new side's line for `oldLine` in one hunk of a unified diff: the line itself when it stayed,
 * or the line now standing where a deleted one was. Null when the hunk doesn't cover it.
 */
export function newLineForOld(hunk: string, oldLine: number): number | null {
  const [header, ...rows] = hunk.split('\n')
  const start = HEADER.exec(header ?? '')
  if (!start) return null
  let old = Number(start[1])
  let line = Number(start[2])
  for (const row of rows) {
    const kind = row[0]
    if (kind === '+') line += 1
    else if (kind === ' ' || kind === '-') {
      // A hunk that deletes a whole file starts at new line 0.
      if (old === oldLine) return Math.max(line, 1)
      old += 1
      if (kind === ' ') line += 1
    } else if (kind !== '\\') break
  }
  return null
}
