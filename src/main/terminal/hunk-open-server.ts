import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { isPlainObject } from '../../shared/plain-object'

/** What hunk's `o` asks for: a file of the review, and the line under hunk's marker. */
export type HunkOpenRequest = {
  /** As hunk shows it: relative to the repository hunk runs in. */
  path: string
  line: number | null
  side: 'old' | 'new'
  /** The selected hunk's patch, to place an old-side line in the file as it is now. */
  hunk: string | null
}
/** Opens the request in the terminal's window; the reason it can't, or null. */
type Opener = (terminalId: string, request: HunkOpenRequest) => Promise<string | null>

// A hunk's patch can be long; the rest of a request is small.
const maxFrameBytes = 256 * 1024
const maxConnections = 16
const requestDeadlineMs = 5_000

const isLine = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)

function parseRequest(
  input: unknown
): (HunkOpenRequest & { terminal: string; token: string }) | null {
  if (!isPlainObject(input)) return null
  const { terminal, token, path, line, side, hunk } = input
  if (typeof terminal !== 'string' || typeof token !== 'string' || typeof path !== 'string')
    return null
  if (path === '' || path.length > 4096 || !isLine(line)) return null
  if (side !== 'old' && side !== 'new') return null
  if (hunk !== null && typeof hunk !== 'string') return null
  return { terminal, token, path, line, side, hunk }
}

/**
 * A Unix socket in a private directory where the hunk extension in each hunk tab asks the app to
 * open a file in the editor, with its tab's token: no other program, nor another tab, can.
 */
export class HunkOpenServer {
  #server: Promise<{ server: Server; directory: string; path: string } | undefined> | undefined
  #tokens = new Map<string, Buffer>()
  #opener: Opener

  constructor(opener: Opener) {
    this.#opener = opener
  }

  /** The variables hunk's extension needs to reach the app for `terminalId`; none off Unix. */
  async register(terminalId: string): Promise<Record<string, string>> {
    const endpoint = await this.#start()
    if (!endpoint) return {}
    const token = randomBytes(32).toString('hex')
    this.#tokens.set(terminalId, Buffer.from(token))
    return {
      HATFIELD_HUNK_OPEN: endpoint,
      HATFIELD_HUNK_TERMINAL: terminalId,
      HATFIELD_HUNK_TOKEN: token
    }
  }

  revoke(terminalId: string): void {
    this.#tokens.delete(terminalId)
  }

  async stop(): Promise<void> {
    const started = await this.#server
    this.#server = undefined
    this.#tokens.clear()
    if (!started) return
    const closed = once(started.server, 'close')
    started.server.close()
    await closed
    await rm(started.directory, { recursive: true, force: true })
  }

  #start(): Promise<string | undefined> {
    this.#server ??= this.#listen().catch((error: unknown) => {
      console.error('The hunk open socket failed to start:', error)
      this.#server = undefined
      return undefined
    })
    return this.#server.then((started) => started?.path)
  }

  async #listen(): Promise<{ server: Server; directory: string; path: string } | undefined> {
    if (process.platform !== 'linux' && process.platform !== 'darwin') return undefined
    // Not os.tmpdir(): macOS's is too long for a socket path.
    const directory = await mkdtemp(join(await realpath('/tmp'), 'h360-'))
    const path = join(directory, 'hunk-open')
    const server = createServer({ allowHalfOpen: true }, (socket) => this.#connect(socket))
    server.maxConnections = maxConnections
    try {
      await chmod(directory, 0o700)
      const listening = once(server, 'listening')
      server.listen(path)
      await listening
      await chmod(path, 0o600)
      server.on('error', (error) => console.error('The hunk open socket failed:', error))
      return { server, directory, path }
    } catch (error) {
      server.close()
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }

  #connect(socket: Socket): void {
    const deadline = setTimeout(() => socket.destroy(), requestDeadlineMs)
    socket.on('close', () => clearTimeout(deadline))
    socket.on('error', () => socket.destroy())
    const chunks: Buffer[] = []
    let size = 0
    const reply = (error: string | null): void => {
      socket.end(`${JSON.stringify(error === null ? { ok: true } : { ok: false, error })}\n`)
    }
    const onData = (chunk: Buffer): void => {
      const newline = chunk.indexOf(10)
      size += newline === -1 ? chunk.length : newline
      if (size > maxFrameBytes) {
        socket.off('data', onData)
        return reply('The request is too large.')
      }
      chunks.push(newline === -1 ? chunk : chunk.subarray(0, newline))
      if (newline === -1) return
      socket.off('data', onData)
      void this.#answer(Buffer.concat(chunks)).then(reply, (error: unknown) =>
        reply(error instanceof Error ? error.message : 'Opening the file failed.')
      )
    }
    socket.on('data', onData)
  }

  async #answer(frame: Buffer): Promise<string | null> {
    let input: unknown
    try {
      input = JSON.parse(frame.toString('utf8'))
    } catch {
      return 'The request isn’t valid.'
    }
    const request = parseRequest(input)
    if (!request) return 'The request isn’t valid.'
    const { terminal, token, ...open } = request
    const expected = this.#tokens.get(terminal)
    const given = Buffer.from(token)
    if (!expected || given.length !== expected.length || !timingSafeEqual(given, expected))
      return 'This hunk isn’t one of Hatfield 360’s tabs.'
    return this.#opener(terminal, open)
  }
}
