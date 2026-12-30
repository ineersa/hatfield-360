import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import type { AgentPeer } from '../../shared/agent-api'
import type { MailboxDelivery, MailboxEntry } from '../../shared/mailbox-api'
import { conversationKey } from '../../shared/recent-conversation'
import { agentStatusServer, type AgentStatusServer } from '../agent-status/status-server'
import {
  MAIL_APP_SENDER,
  MAIL_LEAD_ADDRESS,
  MAIL_MAX_FRAME_BYTES,
  MAIL_UNREAD_TTL_MS,
  parseMailRequest,
  type MailAgent,
  type MailError,
  type MailMessage,
  type MailProvider,
  type MailRecentSession,
  type MailReply,
  type MailRequest
} from './agent-mail-protocol'
import { MailboxHistory } from './mailbox-history'
import { MailNames } from './mail-names'
import { PairRateLimit } from './pair-rate-limit'
import type { PeerNamesStore } from './peer-names-file'
import type { WorkerHost } from './worker-host'
import { COPY_NOTE } from './worker-notices'
import { Workers, type LaunchStatus, type Result } from './workers'
import {
  deliveredPrompt,
  isHarnessPrompt,
  matchesDeliveredText,
  type DeliveredPrompt
} from './worker-observation'

const MAX_PENDING = 100
const EXPIRY_SWEEP_MS = 60_000

type Pending = {
  message: MailMessage
  fromLaunch: string | null
  /** The sender's name, whose mailbox shows how its message ended up. */
  fromName: string | null
  toName: string
}
type Request<T extends MailRequest['type']> = Extract<MailRequest, { type: T }>

/** Holds each agent's mailbox and delivers to its channel process, which connects with launch credentials. */
export class AgentMailServer {
  readonly #status: AgentStatusServer
  readonly #now: () => number
  readonly #names = new MailNames()
  readonly #workers: Workers
  readonly #rate = new PairRateLimit()
  #server: Server | undefined
  #directory: string | undefined
  #loaded: Promise<void> | undefined
  #path: Promise<string | undefined> | undefined
  #sweep: NodeJS.Timeout | undefined
  /** Each launch's receiving connections, oldest first: the first open one gets the mail, the others stand by. */
  readonly #receivers = new Map<string, Set<Socket>>()
  /** Every accepted connection, so stopping closes them all, including ones that never said hello. */
  readonly #sockets = new Set<Socket>()
  /** Each launch's authenticated connections, receiving or send-only, closed together when it closes. */
  readonly #launchSockets = new Map<string, Set<Socket>>()
  /** Launches that have authenticated on the mail socket, proving the agent process is running even without status telemetry. */
  readonly #connected = new Set<string>()
  readonly #pending = new Map<string, Pending[]>()
  readonly #delivered = new Map<string, DeliveredPrompt[]>()
  readonly #history = new MailboxHistory()
  readonly #namesErrorNotified = new Set<string>()
  #namesLoadError: string | undefined
  #unsubscribe: (() => void) | undefined
  #peersChanged: (() => void) | undefined

  constructor(
    status: AgentStatusServer = agentStatusServer,
    options: { workers?: WorkerHost; names?: PeerNamesStore; now?: () => number } = {}
  ) {
    this.#status = status
    this.#now = options.now ?? Date.now
    this.#workers = new Workers({
      names: this.#names,
      live: () => this.#live(),
      snapshot: () => this.#status.snapshot(),
      state: (launch) => this.#state(launch),
      queued: (launchId) => (this.#pending.get(launchId)?.length ?? 0) > 0,
      rememberDelivery: (launchId, text) => this.#rememberDelivery(launchId, text),
      tell: (launchId, text) => this.#deliver(launchId, this.#appMail(text, null), null),
      reopened: (launchId, conversation) => this.#reopened(launchId, conversation),
      changed: () => this.#peersChanged?.()
    })
    this.#names.protect(() => this.#workers.protectedEntries())
    if (options.names) this.useNames(options.names)
    if (options.workers) this.useWorkers(options.workers)
  }

  /** Persists peer names across restarts; call before `start`. */
  useNames(store: PeerNamesStore): void {
    this.#names.use(store)
  }

  /** Lets peers start workers through the app; until then workers are off. Call before `start`. */
  useWorkers(host: WorkerHost): void {
    this.#workers.use(host)
  }

  /** The socket path, or undefined where agent mail isn't available. */
  start(parent = '/tmp'): Promise<string | undefined> {
    this.#path ??= this.#listen(parent).catch((error: unknown) => {
      console.error('Agent mail listener failed:', error)
      // The next launch tries again rather than going without mail for the app's life.
      this.#path = undefined
      return undefined
    })
    return this.#path
  }

  async #load(): Promise<void> {
    try {
      await this.#names.load()
    } catch (error) {
      console.error('Loading peer names failed:', error)
      this.#namesLoadError =
        'Peer names could not be read. No saved names were restored; the saved file is preserved.'
    }
    await this.#workers.load()
    for (const launch of this.#live()) this.#observeConversation(launch.launchId)
  }

  async #listen(parent: string): Promise<string | undefined> {
    if (process.platform !== 'linux' && process.platform !== 'darwin') return undefined
    // Loaded once: a retry after a failed listen must not restore names and workers twice.
    await (this.#loaded ??= this.#load())
    const directory = await mkdtemp(join(await realpath(parent), 'h360-'))
    const path = join(directory, 'mail')
    const server = createServer((socket) => this.#connect(socket))
    try {
      await chmod(directory, 0o700)
      const listening = once(server, 'listening')
      server.listen(path)
      await listening
      await chmod(path, 0o600)
    } catch (error) {
      server.close()
      await rm(directory, { recursive: true, force: true })
      throw error
    }
    this.#directory = directory
    this.#server = server
    this.#unsubscribe = this.#status.subscribe((change) => {
      if (change.kind === 'exited') this.#closed(change.launchId, change.reason, change.error)
      else if (change.kind === 'revoked') this.#closed(change.launchId)
      else if (change.kind === 'event') {
        this.#observeConversation(change.launchId)
        if (
          change.event.kind === 'prompt.submitted' &&
          (isHarnessPrompt(
            this.#provider(change.launchId),
            change.event.origin,
            change.event.text
          ) ||
            this.#delivered
              .get(change.launchId)
              ?.some(
                (delivered) =>
                  change.event.kind === 'prompt.submitted' &&
                  matchesDeliveredText(change.event.text, delivered)
              ))
        )
          return
        this.#workers.observe(change.launchId, change.event)
      }
    })
    this.#sweep = setInterval(() => this.expire(this.#now()), EXPIRY_SWEEP_MS).unref()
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
    await this.#workers.shelve()
    await this.#names.saved()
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
        this.#return(entry, `${entry.toName} did not read it within an hour`)
    }
  }

  /** An open launch's name and lead, for the app's own views. */
  peer(launchId: string): AgentPeer | null {
    const live = this.#live()
    const launch = live.find((entry) => entry.launchId === launchId)
    if (!launch) return null
    const { worker, lead } = this.#workers.describe(launch, undefined, live)
    return { name: this.#names.of(launchId), worker, lead, group: this.#workers.group(launch) }
  }

  /** Whether the launch's lead stopped the turn it still reports as working: an interrupted turn isn't always reported as over. */
  stopped(launchId: string): boolean {
    const turn = this.#live().find((entry) => entry.launchId === launchId)?.session?.telemetry?.turn
    return turn?.status === 'working' && this.#workers.stopped(launchId, turn.id)
  }

  /** Called when who leads whom, or a stopped worker's state, changes without a status event. */
  onPeersChanged(listener: () => void): void {
    this.#peersChanged = listener
  }

  /** A peer's mail since the app started, oldest first. */
  mailbox(name: string): MailboxEntry[] {
    return this.#history.of(name)
  }

  /** Told the name of each peer whose mailbox changed. */
  onMailboxChanged(listener: (name: string) => void): () => void {
    return this.#history.subscribe(listener)
  }

  /** The open peers, as the caller sees them when one is given. */
  roster(caller?: string): MailAgent[] {
    const live = this.#live()
    return live
      .filter((launch) => caller === undefined || this.#workers.sees(caller, launch, live))
      .map((launch) => this.#describe(launch, caller, live))
  }

  #provider(launchId: string): MailProvider | null {
    const launch = this.#status.snapshot().find((entry) => entry.launchId === launchId)
    return launch?.agent?.provider ?? launch?.session?.provider ?? null
  }

  #live(): LaunchStatus[] {
    return this.#status
      .snapshot()
      .filter((launch) => launch.process === 'active' && launch.agent !== undefined)
  }

  #state(launch: LaunchStatus): MailAgent['state'] {
    const observed = this.#workers.observedState(launch.launchId)
    if (observed) return observed
    const live = launch.session?.telemetry
    if (!live)
      return this.#connected.has(launch.launchId) || launch.session !== undefined
        ? 'unknown'
        : 'starting'
    if (live.attention) return 'needs-input'
    if (live.turn?.status === 'working')
      return this.#workers.stopped(launch.launchId, live.turn.id) ? 'idle' : 'working'
    if ((live.activeSubagents ?? 0) > 0 || (live.backgroundScripts ?? 0) > 0) return 'working'
    return live.turn?.status === 'unknown' ? 'unknown' : 'idle'
  }

  #describe(launch: LaunchStatus, caller: string | undefined, live: LaunchStatus[]): MailAgent {
    return {
      name: this.#names.of(launch.launchId),
      provider: launch.agent?.provider ?? launch.session?.provider ?? null,
      project: launch.agent?.project ?? null,
      cwd: launch.cwd,
      title: launch.session?.title ?? null,
      state: this.#state(launch),
      receiving: this.#receiver(launch.launchId) !== undefined,
      you: launch.launchId === caller,
      ...this.#workers.describe(launch, caller, live)
    }
  }

  #receiver(launchId: string): Socket | undefined {
    return [...(this.#receivers.get(launchId) ?? [])].find((socket) => socket.writable)
  }

  #closed(launchId: string, reason?: string, error?: string): void {
    this.#delivered.delete(launchId)
    this.#namesErrorNotified.delete(launchId)
    const name = this.#names.known(launchId)
    for (const socket of this.#launchSockets.get(launchId) ?? []) socket.destroy()
    this.#launchSockets.delete(launchId)
    this.#connected.delete(launchId)
    this.#receivers.delete(launchId)
    const queue = this.#pending.get(launchId) ?? []
    this.#pending.delete(launchId)
    this.#names.release(launchId)
    for (const entry of queue)
      this.#return(entry, `${name ?? 'the agent'} closed before reading it`)
    this.#workers.closed(launchId, name, reason, error)
  }

  #reopened(launchId: string, conversation: string): void {
    this.#names.reopen(launchId, conversation)
    this.#notifyNamesLoadError(launchId)
  }

  #observeConversation(launchId: string): void {
    const launch = this.#live().find((entry) => entry.launchId === launchId)
    if (!launch?.session) return
    if (launch.agent && launch.session.provider !== launch.agent.provider) return
    const provider = launch.agent?.provider ?? launch.session.provider
    const key = conversationKey({
      provider,
      providerSessionId: launch.session.id,
      cwd: launch.cwd
    })
    if (!key) return
    this.#names.observeConversation(launchId, key)
    this.#notifyNamesLoadError(launchId)
  }

  #notifyNamesLoadError(launchId: string): void {
    if (!this.#namesLoadError || this.#namesErrorNotified.has(launchId)) return
    this.#namesErrorNotified.add(launchId)
    this.#deliver(launchId, this.#appMail(this.#namesLoadError, null), null)
  }

  #appMail(text: string, replyTo: string | null): MailMessage {
    return { id: randomUUID(), from: MAIL_APP_SENDER, text, replyTo, sentAt: this.#now() }
  }

  /** Records how a queued message ended up, in its recipient's and its sender's mailboxes. */
  #settle({ message, fromName, toName }: Pending, delivery: MailboxDelivery): void {
    this.#history.settle(toName, message.id, delivery)
    if (fromName) this.#history.settle(fromName, message.id, delivery)
  }

  /** Gives a queued message nobody read back to its sender. */
  #return(entry: Pending, reason: string): void {
    this.#settle(entry, { state: 'returned', reason })
    this.#notice(entry, reason)
  }

  /** Tells a sender its message went undelivered; notices about notices are dropped. */
  #notice({ message, fromLaunch, toName }: Pending, reason: string): void {
    // A sender that has closed hears nothing; its mailbox already shows the message returned.
    if (!fromLaunch || this.#names.known(fromLaunch) === undefined) return
    const text = `Your message ${message.id} to ${toName} was not delivered: ${reason}.`
    this.#deliver(fromLaunch, this.#appMail(text, message.id), null)
  }

  #rememberDelivery(launchId: string, delivery: string | MailMessage): void {
    this.#delivered.set(
      launchId,
      [...(this.#delivered.get(launchId) ?? []), deliveredPrompt(delivery)].slice(-100)
    )
  }

  /** `shown` is the text its mailbox keeps, when the agent is given more than the message (a lead's copy). */
  #deliver(
    launchId: string,
    message: MailMessage,
    fromLaunch: string | null,
    shown = message.text
  ): boolean {
    const receiver = this.#receiver(launchId)
    const toName = this.#names.of(launchId)
    const delivered = receiver !== undefined
    this.#history.add(toName, {
      id: message.id,
      direction:
        message.from === MAIL_APP_SENDER
          ? 'notice'
          : message.cc === undefined
            ? 'received'
            : 'copy',
      peer: message.from,
      to: message.to ?? null,
      text: shown,
      replyTo: message.replyTo,
      sentAt: message.sentAt,
      delivery: { state: delivered ? 'delivered' : 'queued' }
    })
    if (delivered) {
      this.#rememberDelivery(launchId, message)
      receiver.write(`${JSON.stringify({ type: 'mail', message } satisfies MailReply)}\n`)
      return true
    }
    const fromName = fromLaunch === null ? null : (this.#names.known(fromLaunch) ?? null)
    const queue = this.#pending.get(launchId) ?? []
    queue.push({ message, fromLaunch, fromName, toName })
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
      this.#receivers.get(launchId)?.delete(socket)
    })
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      for (let newline = buffered.indexOf(10); newline !== -1; newline = buffered.indexOf(10)) {
        if (newline > MAIL_MAX_FRAME_BYTES) {
          socket.destroy()
          return
        }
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
      this.#connected.add(request.launchId)
      reply({
        type: 'hello',
        ok: true,
        name: this.#names.of(request.launchId),
        worker: this.#workers.leadSessionOf(request.launchId) !== undefined
      })
      if (request.receive === false) return request.launchId
      const receivers = this.#receivers.get(request.launchId) ?? new Set<Socket>()
      receivers.add(socket)
      this.#receivers.set(request.launchId, receivers)
      // Mail only waits while no receiving connection is open, so a standby finds none here.
      const queue = this.#pending.get(request.launchId) ?? []
      this.#pending.delete(request.launchId)
      for (const entry of queue) {
        this.#rememberDelivery(request.launchId, entry.message)
        reply({ type: 'mail', message: entry.message })
        this.#settle(entry, { state: 'delivered' })
      }
      return request.launchId
    }
    if (!request || request.type === 'hello') {
      const id = typeof input === 'object' && input !== null && 'id' in input ? input.id : null
      if (typeof id === 'number') reply({ type: 'result', id, ok: false, error: 'invalid' })
      return launchId
    }
    const result = this.#handle(launchId, request)
    if (result instanceof Promise)
      void result.then(reply, (error: unknown) => {
        console.error('Agent mail request failed:', error)
        reply({ type: 'result', id: request.id, ok: false, error: 'launch-failed' })
      })
    else reply(result)
    return launchId
  }

  #handle(
    caller: string,
    request: Exclude<MailRequest, { type: 'hello' }>
  ): Result | Promise<Result> {
    switch (request.type) {
      case 'agents':
        return this.#agents(caller, request)
      case 'send':
        return this.#send(caller, request)
      case 'start':
        return this.#workers.start(caller, request)
      case 'resume':
        return this.#workers.resume(caller, request)
      case 'read':
        return this.#workers.read(caller, request)
      default:
        return this.#workers.stopOrClose(caller, request)
    }
  }

  async #agents(caller: string, { id, show = 'open' }: Request<'agents'>): Promise<Result> {
    if (show === 'recent') return this.#recent(caller, id)
    const agents = show === 'closed' ? [] : this.roster(caller)
    const closed = show === 'open' ? {} : { closed: await this.#workers.closedOf(caller) }
    const answer = { type: 'result' as const, id, ok: true as const, agents, ...closed }
    return this.#withFolders(caller, answer)
  }

  async #recent(caller: string, id: number): Promise<Result> {
    let recent: MailRecentSession[] = []
    try {
      recent = await this.#workers.recentFor(caller)
    } catch (error) {
      console.error('Listing recent sessions failed:', error)
    }
    return this.#withFolders(caller, { type: 'result', id, ok: true, agents: [], recent })
  }

  #withFolders<T extends Result & { ok: true }>(caller: string, answer: T): T | Promise<T> {
    const folders = this.#workers.foldersFor(caller)
    if (!folders) return answer
    return folders.then(
      (names) => ({ ...answer, folders: names }),
      (error: unknown) => {
        console.error('Listing workspace folders failed:', error)
        return answer
      }
    )
  }

  #send(caller: string, request: Request<'send'>): Result {
    const refused = (error: MailError): Result => ({
      type: 'result',
      id: request.id,
      ok: false,
      error
    })
    const live = this.#live()
    const to = request.to.trim().toLowerCase()
    const callerLead = this.#workers.leadSessionOf(caller)
    const toLead = to === MAIL_LEAD_ADDRESS && callerLead !== undefined
    const recipient = toLead
      ? this.#workers.leadLaunch(callerLead, live)
      : live.find(
          (launch) =>
            this.#names.of(launch.launchId) === to && this.#workers.sees(caller, launch, live)
        )
    if (!recipient) return refused(toLead ? 'lead-closed' : 'unknown-recipient')
    if (recipient.launchId === caller) return refused('self')
    // Mail between two workers is copied to their lead, so it can't go while the lead is closed.
    const copyTo =
      callerLead !== undefined && this.#workers.leadSessionOf(recipient.launchId) === callerLead
        ? (this.#workers.leadLaunch(callerLead, live) ?? null)
        : undefined
    if (copyTo === null) return refused('lead-closed')
    const full = (launch: LaunchStatus) =>
      (this.#pending.get(launch.launchId)?.length ?? 0) >= MAX_PENDING
    if (full(recipient) || (copyTo && full(copyTo))) return refused('mailbox-full')
    const from = this.#names.of(caller)
    const toName = this.#names.of(recipient.launchId)
    if (!this.#rate.allow(from, toName, this.#now())) return refused('rate-limited')
    const message: MailMessage = {
      id: randomUUID(),
      from,
      text: request.text,
      replyTo: request.replyTo ?? null,
      sentAt: this.#now()
    }
    const briefing = this.#workers.briefing(recipient.launchId, caller)
    if (briefing) this.#deliver(recipient.launchId, this.#appMail(briefing, null), null)
    const delivered = this.#deliver(recipient.launchId, message, caller)
    this.#history.add(from, {
      id: message.id,
      direction: 'sent',
      peer: toName,
      to: null,
      text: message.text,
      replyTo: message.replyTo,
      sentAt: message.sentAt,
      delivery: { state: delivered ? 'delivered' : 'queued' }
    })
    // Only the lead's copy carries `to` and `cc`: they mark a message as not addressed to its reader.
    if (copyTo)
      this.#deliver(
        copyTo.launchId,
        {
          ...message,
          text: `${COPY_NOTE}\n\n${message.text}`,
          to: toName,
          cc: this.#names.of(copyTo.launchId)
        },
        null,
        message.text
      )
    return { type: 'result', id: request.id, ok: true, messageId: message.id, delivered }
  }
}

export const agentMailServer = new AgentMailServer()
