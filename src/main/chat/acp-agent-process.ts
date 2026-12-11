import {
  client,
  type ClientContext,
  type InitializeResponse,
  ndJsonStream
} from '@agentclientprotocol/sdk/unstable'
import { type ChildProcess, spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import type { ChatProvider } from '../../shared/settings-api'
import type { ChatAgentCommand } from './chat-agent-launch'

/** Lines of the agent's stderr kept to explain a failed start or crash. */
const STDERR_LINES = 20

/** How long a stopped agent gets to exit: Hatfield deletes its temporary sessions in it. */
const EXIT_GRACE_MS = 5000

type ClientBuilder = ReturnType<typeof client>

/** An ACP agent's process and the client's connection to it over stdio. */
export type AcpAgentProcess = {
  child: ChildProcess
  agent: ClientContext
  /** Aborts when the connection closes. */
  connectionLost: AbortSignal
  /** The last lines it printed to stderr, to explain a failure. */
  stderr: string[]
}

/** Starts the agent and connects to it; `handle` adds the client's request and notification handlers. */
export function startAcpAgent(
  command: ChatAgentCommand,
  cwd: string,
  handle: (builder: ClientBuilder) => ClientBuilder
): AcpAgentProcess {
  const child = spawn(command.file, command.args, {
    cwd,
    // Its own session: an interactive shell would take over the terminal `pnpm dev` runs in and stop main.
    detached: true,
    env: command.env,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const stderr: string[] = []
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr.push(...chunk.split('\n').filter(Boolean))
    stderr.splice(0, Math.max(0, stderr.length - STDERR_LINES))
  })
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
  )
  const connection = handle(client({ name: 'hatfield-360' })).connect(stream)
  return { child, agent: connection.agent, connectionLost: connection.signal, stderr }
}

/** The exits of agents stopped with `stopAcpAgent` that haven't exited yet. */
const stopping = new Set<Promise<void>>()

/**
 * Ends the agent's process; Hatfield first gets its input closed, its own way to end. Quitting
 * waits for it in `agentsStopped`, so the fallback kill isn't lost with the app.
 */
export function stopAcpAgent(child: ChildProcess, provider: ChatProvider): void {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.once('error', () => resolve())
    })
    stopping.add(exited)
    void exited.then(() => stopping.delete(exited))
  }
  // Only a client disconnect deletes a temporary Hatfield session; a kill leaves it on disk for a day.
  if (provider === 'hatfield') child.stdin?.end()
  else child.kill()
  // One that hasn't exited by then is killed outright, so quitting never waits on it forever.
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, EXIT_GRACE_MS).unref()
}

/** Resolves once every agent stopped so far has exited. */
export async function agentsStopped(): Promise<void> {
  await Promise.all(stopping)
}

/** Refuses a Hatfield too old to take the client's system prompt, which the app's sessions need. */
export function requireHatfieldSystemPrompt(initialized: InitializeResponse): void {
  if (!initialized.agentCapabilities?.sessionCapabilities?.systemPrompt)
    throw new Error(
      "This Hatfield is too old for Hatfield 360: it doesn't take the app's system prompt. Update Hatfield to v0.1.12 or later."
    )
}
