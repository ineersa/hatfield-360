import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Writes `bin/hunk`, a shell script standing in for hunk, past the `--extension <path>` the app
 * puts first (hunk-open.spec.ts runs that extension).
 */
export async function writeFakeHunk(bin: string, script: string): Promise<void> {
  await writeFile(join(bin, 'hunk'), `#!/bin/sh\n[ "$1" = --extension ] && shift 2\n${script}`)
  await chmod(join(bin, 'hunk'), 0o755)
}
