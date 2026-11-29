// Loaded by the hunk in Hatfield 360's hunk tabs (`hunk … --extension`): `o` opens the line under
// hunk's marker in Hatfield's editor. hunk runs it with Bun, so it imports nothing but node:net.
import { connect } from 'node:net'

type Side = 'old' | 'new'
type Selection = {
  file: {
    path: string
    patch: string
    hunks?: readonly { newRange?: readonly [number, number] }[]
  } | null
  hunkIndex: number | null
  currentLine: { side: Side; line: number } | null
}
type Context = {
  selection: Selection
  notify: (message: string, type?: 'info' | 'warning' | 'error') => void
}
type Hunk = {
  registerCommand: (
    command: { id: string; title: string; key: string },
    handler: (context: Context) => Promise<void>
  ) => void
}

/** One request to the app, answered with `{ ok: true }` or the reason it couldn't open. */
function ask(request: object): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(process.env.HATFIELD_HUNK_OPEN ?? '')
    let reply = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => (reply += chunk))
    socket.on('close', () => resolve(reply))
    socket.on('error', reject)
    socket.write(`${JSON.stringify(request)}\n`)
  })
}

const failure = (reply: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(reply)
    if (typeof parsed === 'object' && parsed !== null && 'ok' in parsed && parsed.ok === true)
      return null
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed)
      return String(parsed.error)
  } catch {
    // Not JSON: Hatfield went away mid-request.
  }
  return 'Hatfield 360 didn’t answer.'
}

export default function openInHatfield(hunk: Hunk): void {
  hunk.registerCommand(
    { id: 'hatfield.openInEditor', title: 'Open in Hatfield', key: 'o' },
    async ({ selection, notify }) => {
      const file = selection.file
      if (!file) return notify('Select a file to open.', 'warning')
      const index = selection.hunkIndex
      // Without hunk's line marker, the selected hunk's first line.
      const start = index === null ? undefined : file.hunks?.[index]?.newRange?.[0]
      const line =
        selection.currentLine ??
        (start === undefined ? null : { side: 'new' as const, line: start })
      // The selected hunk's patch, to place a deleted line in the file as it is now.
      const hunkPatch =
        line?.side === 'old' && index !== null
          ? (file.patch.split(/^(?=@@ )/m).filter((part) => part.startsWith('@@ '))[index] ?? null)
          : null
      const error = await ask({
        terminal: process.env.HATFIELD_HUNK_TERMINAL,
        token: process.env.HATFIELD_HUNK_TOKEN,
        path: file.path,
        line: line?.line ?? null,
        side: line?.side ?? 'new',
        hunk: hunkPatch
      })
        .then(failure)
        .catch(() => 'Hatfield 360 isn’t listening.')
      if (error) notify(error, 'error')
    }
  )
}
