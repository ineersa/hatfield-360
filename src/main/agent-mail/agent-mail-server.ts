import { randomInt, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import { agentStatusServer, type AgentStatusServer } from '../agent-status/status-server'
import {
  MAIL_APP_SENDER,
  MAIL_MAX_FRAME_BYTES,
  MAIL_UNREAD_TTL_MS,
  parseMailRequest,
  type MailAgent,
  type MailMessage,
  type MailReply
} from './agent-mail-protocol'

const ANIMALS = [
  'otter',
  'heron',
  'wren',
  'lynx',
  'marten',
  'finch',
  'badger',
  'plover',
  'stoat',
  'ibis',
  'vole',
  'kestrel',
  'newt',
  'egret',
  'puffin',
  'hare',
  'tern',
  'bison',
  'raven',
  'gecko',
  'mole',
  'lark',
  'okapi',
  'swift',
  'yak',
  'crane',
  'dingo',
  'quail',
  'tapir',
  'shrew',
  'falcon',
  'osprey',
  'condor',
  'magpie',
  'robin',
  'sparrow',
  'swallow',
  'pelican',
  'stork',
  'bittern',
  'curlew',
  'dunlin',
  'gannet',
  'petrel',
  'albatross',
  'toucan',
  'hornbill',
  'cassowary',
  'emu',
  'kiwi',
  'beaver',
  'marmot',
  'lemming',
  'hamster',
  'gopher',
  'pika',
  'ferret',
  'mink',
  'weasel',
  'wolverine',
  'coyote',
  'jackal',
  'fox',
  'lemur',
  'gibbon',
  'tamarin',
  'sloth',
  'armadillo',
  'pangolin',
  'aardvark',
  'koala',
  'wombat',
  'wallaby',
  'numbat',
  'quokka',
  'possum',
  'ocelot',
  'serval',
  'caracal',
  'cheetah',
  'jaguar',
  'puma',
  'panther',
  'leopard',
  'civet',
  'meerkat',
  'mongoose',
  'hyena',
  'zebra',
  'gazelle',
  'impala',
  'kudu',
  'eland',
  'oryx',
  'ibex',
  'chamois',
  'moose',
  'elk',
  'caribou',
  'walrus',
  'seal',
  'manatee',
  'dolphin',
  'narwhal',
  'orca',
  'beluga',
  'axolotl',
  'salamander',
  'iguana',
  'tortoise'
]
const MAX_PENDING = 100
const EXPIRY_SWEEP_MS = 60_000

type Pending = { message: MailMessage; fromLaunch: string | null; toName: string }
type Status = ReturnType<AgentStatusServer['snapshot']>[number]

/** Holds each agent's mailbox and delivers to its channel process, which connects with launch credentials. */
export class AgentMailServer {
  readonly #status: AgentStatusServer
  #server: Server | undefined
  #directory: string | undefined
  #path: Promise<string | undefined> | undefined
  #sweep: NodeJS.Timeout | undefined
  readonly #names = new Map<string, string>()
  readonly #issued = new Set<string>()
  /** The one connection per launch that mail is pushed to. */
  readonly #receivers = new Map<string, Socket>()
  /** Every accepted connection, so stopping closes them all, including ones that never said hello. */
  readonly #sockets = new Set<Socket>()
  /** Each launch's authenticated connections, receiving or send-only, closed together when it closes. */
  readonly #launchSockets = new Map<string, Set<Socket>>()
  readonly #pending = new Map<string, Pending[]>()
  #unsubscribe: (() => void) | undefined

  constructor(status: AgentStatusServer = agentStatusServer) {
    this.#status = status
  }

  /** The socket path, or undefined where agent mail isn't available. */
  start(parent = '/tmp'): Promise<string | undefined> {
    this.#path ??= this.#listen(parent).catch((error: unknown) => {
      console.error('Agent mail listener failed:', error)
      return undefined
    })
    return this.#path
  }

  async #listen(parent: string): Promise<string | undefined> {
    if (process.platform !== 'linux' && process.platform !== 'darwin') return undefined
    const directory = await mkdtemp(join(await realpath(parent), 'h360-'))
    this.#directory = directory
    await chmod(directory, 0o700)
    const path = join(directory, 'mail')
    const server = createServer((socket) => this.#connect(socket))
    const listening = once(server, 'listening')
    server.listen(path)
    await listening
    await chmod(path, 0o600)
    this.#server = server
    this.#unsubscribe = this.#status.subscribe((change) => {
      if (change.kind === 'revoked' || change.kind === 'exited') this.#closed(change.launchId)
    })
    this.#sweep = setInterval(() => this.expire(Date.now()), EXPIRY_SWEEP_MS).unref()
    return path
  }

  async stop(): Promise<void> {
    clearInterval(this.#sweep)
    this.#unsubscribe?.()
    for (const socket of this.#sockets) socket.destroy()
    const server = this.#server
    if (server?.listening) {
      const closed = once(server, 'close')
      server.close()
      await closed
    }
    if (this.#directory) await rm(this.#directory, { recursive: true, force: true })
  }

  /** Returns mail nobody took within the hour to its senders. */
  expire(now: number): void {
    for (const [launchId, queue] of this.#pending) {
      const expired = queue.filter((entry) => now - entry.message.sentAt >= MAIL_UNREAD_TTL_MS)
      if (!expired.length) continue
      this.#pending.set(
        launchId,
        queue.filter((entry) => !expired.includes(entry))
      )
      for (const entry of expired)
        this.#notice(entry, `${entry.toName} did not read it within an hour`)
    }
  }

  roster(caller?: string): MailAgent[] {
    return this.#live().map((launch) => this.#describe(launch, caller))
  }

  #live(): Status[] {
    return this.#status
      .snapshot()
      .filter((launch) => launch.process === 'active' && launch.agent !== undefined)
  }

  /** A name like `heron-482`, never given to another launch while the app runs, so a stale name can't reach a newcomer. */
  #name(launchId: string): string {
    const known = this.#names.get(launchId)
    if (known) return known
    let name: string
    do {
      name = `${ANIMALS[randomInt(ANIMALS.length)] ?? 'agent'}-${randomInt(100, 1000)}`
    } while (this.#issued.has(name))
    this.#issued.add(name)
    this.#names.set(launchId, name)
    return name
  }

  #describe(launch: Status, caller?: string): MailAgent {
    const live = launch.session?.telemetry
    const state: MailAgent['state'] = !live
      ? 'starting'
      : live.attention
        ? 'needs-input'
        : live.turn?.status === 'working' || (live.activeSubagents ?? 0) > 0
          ? 'working'
          : 'idle'
    return {
      name: this.#name(launch.launchId),
      provider: launch.agent?.provider ?? launch.session?.provider ?? null,
      project: launch.agent?.project ?? null,
      cwd: launch.cwd,
      title: launch.session?.title ?? null,
      state,
      receiving: this.#receivers.has(launch.launchId),
      you: launch.launchId === caller
    }
  }

  #closed(launchId: string): void {
    const name = this.#names.get(launchId)
    for (const socket of this.#launchSockets.get(launchId) ?? []) socket.destroy()
    this.#launchSockets.delete(launchId)
    this.#receivers.delete(launchId)
    const queue = this.#pending.get(launchId) ?? []
    this.#pending.delete(launchId)
    this.#names.delete(launchId)
    for (const entry of queue)
      this.#notice(entry, `${name ?? 'the agent'} closed before reading it`)
  }

  /** Tells a sender its message went undelivered; notices about notices are dropped. */
  #notice({ message, fromLaunch, toName }: Pending, reason: string): void {
    if (!fromLaunch) return
    const notice = {
      id: randomUUID(),
      from: MAIL_APP_SENDER,
      text: `Your message ${message.id} to ${toName} was not delivered: ${reason}.`,
      replyTo: message.id,
      sentAt: Date.now()
    }
    this.#deliver(fromLaunch, notice, null)
  }

  #deliver(launchId: string, message: MailMessage, fromLaunch: string | null): boolean {
    const receiver = this.#receivers.get(launchId)
    if (receiver && !receiver.destroyed) {
      receiver.write(`${JSON.stringify({ type: 'mail', message } satisfies MailReply)}\n`)
      return true
    }
    const queue = this.#pending.get(launchId) ?? []
    queue.push({ message, fromLaunch, toName: this.#name(launchId) })
    this.#pending.set(launchId, queue)
    return false
  }

  #connect(socket: Socket): void {
    let launchId: string | undefined
    let buffered = Buffer.alloc(0)
    const reply = (value: MailReply) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(value)}\n`)
    }
    socket.on('error', () => socket.destroy())
    this.#sockets.add(socket)
    socket.on('close', () => {
      this.#sockets.delete(socket)
      if (!launchId) return
      this.#launchSockets.get(launchId)?.delete(socket)
      if (this.#receivers.get(launchId) === socket) this.#receivers.delete(launchId)
    })
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      for (let newline = buffered.indexOf(10); newline !== -1; newline = buffered.indexOf(10)) {
        const frame = buffered.subarray(0, newline)
        buffered = buffered.subarray(newline + 1)
        launchId = this.#receive(frame, launchId, socket, reply)
        if (socket.destroyed) return
      }
      if (buffered.length > MAIL_MAX_FRAME_BYTES) socket.destroy()
    })
  }

  #receive(
    frame: Buffer,
    launchId: string | undefined,
    socket: Socket,
    reply: (value: MailReply) => void
  ): string | undefined {
    let input: unknown
    try {
      input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame))
    } catch {
      input = undefined
    }
    const request = parseMailRequest(input)
    if (!launchId) {
      if (request?.type !== 'hello') {
        reply({ type: 'hello', ok: false, error: 'invalid' })
        socket.end()
        return undefined
      }
      const known = this.#live().some((launch) => launch.launchId === request.launchId)
      if (!known || !this.#status.verifyLaunch(request.launchId, request.token)) {
        reply({ type: 'hello', ok: false, error: 'unauthorized' })
        socket.end()
        return undefined
      }
      const sockets = this.#launchSockets.get(request.launchId) ?? new Set<Socket>()
      sockets.add(socket)
      this.#launchSockets.set(request.launchId, sockets)
      reply({ type: 'hello', ok: true, name: this.#name(request.launchId) })
      if (request.receive === false) return request.launchId
      this.#receivers.get(request.launchId)?.destroy()
      this.#receivers.set(request.launchId, socket)
      const queue = this.#pending.get(request.launchId) ?? []
      this.#pending.delete(request.launchId)
      for (const { message } of queue) reply({ type: 'mail', message })
      return request.launchId
    }
    if (!request || request.type === 'hello') {
      const id = typeof input === 'object' && input !== null && 'id' in input ? input.id : null
      if (typeof id === 'number') reply({ type: 'result', id, ok: false, error: 'invalid' })
      return launchId
    }
    if (request.type === 'agents') {
      reply({ type: 'result', id: request.id, ok: true, agents: this.roster(launchId) })
      return launchId
    }
    const recipient = this.#live().find(
      (launch) => this.#name(launch.launchId) === request.to.trim().toLowerCase()
    )
    if (!recipient) {
      reply({ type: 'result', id: request.id, ok: false, error: 'unknown-recipient' })
      return launchId
    }
    if (recipient.launchId === launchId) {
      reply({ type: 'result', id: request.id, ok: false, error: 'self' })
      return launchId
    }
    if ((this.#pending.get(recipient.launchId)?.length ?? 0) >= MAX_PENDING) {
      reply({ type: 'result', id: request.id, ok: false, error: 'mailbox-full' })
      return launchId
    }
    const message: MailMessage = {
      id: randomUUID(),
      from: this.#name(launchId),
      text: request.text,
      replyTo: request.replyTo ?? null,
      sentAt: Date.now()
    }
    const delivered = this.#deliver(recipient.launchId, message, launchId)
    reply({ type: 'result', id: request.id, ok: true, messageId: message.id, delivered })
    return launchId
  }
}

export const agentMailServer = new AgentMailServer()
