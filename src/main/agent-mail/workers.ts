import type { AgentStatusServer } from '../agent-status/status-server'
import type { StatusEvent } from '../agent-status/status-protocol'
import type {
  MailAgent,
  MailClosedWorker,
  MailError,
  MailProvider,
  MailRecentSession,
  MailReply,
  MailRequest,
  WorkerRead
} from './agent-mail-protocol'
import { PEER_GROUP_COUNT } from '../../shared/agent-api'
import { conversationKey } from '../../shared/recent-conversation'
import { ClosedWorkers } from './closed-workers'
import { reportedText, WorkerObservation } from './worker-observation'
import { LeadOwnership } from './lead-ownership'
import { readPage, scalarLength, scalarSlice } from './worker-reading'
import { readHatfieldReply, readWorkerTranscript } from './worker-transcript'
import type { MailNames } from './mail-names'
import type { WorkerHost, WorkerLaunch } from './worker-host'
import {
  resumedWorkerPrompt,
  workerClosedNotice,
  workerJoinedNotice,
  workerPrompt
} from './worker-notices'

export type LaunchStatus = ReturnType<AgentStatusServer['snapshot']>[number]
export type Result = Extract<MailReply, { type: 'result' }>
type Request<T extends MailRequest['type']> = Extract<MailRequest, { type: T }>

type OpenWorker = {
  /** The lead's conversation, so the link outlives the lead's launch. */
  lead: string
  provider: MailProvider
  folder: string
  path: string
  sessionId: string | undefined
  /** The conversation a resumed or restored worker must report; another one is not this worker's. */
  expects: string | undefined
  /** False until the first status event of a resumed or reopened worker, whose last turn is old news. */
  seen: boolean
  /** The turn its lead stopped: an interrupted turn isn't reported as over, so it would stay working. */
  stoppedTurn: string | undefined
  closedByLead: boolean
  /** Whether its conversation has been told it is a worker: false for one resumed or reopened without the lead's prompt, or switched in its pane. */
  briefed: boolean
  observation?: WorkerObservation
  observedEpoch?: number
  lastLaunch?: LaunchStatus
}

type Mailroom = {
  names: MailNames
  live: () => LaunchStatus[]
  snapshot: () => LaunchStatus[]
  state: (launch: LaunchStatus) => MailAgent['state']
  queued: (launchId: string) => boolean
  rememberDelivery: (launchId: string, text: string) => void
  /** Queues an app notice for a launch. */
  tell: (launchId: string, text: string) => void
  /** Who leads whom changed outside a status event the app's own views already follow. */
  changed: () => void
}

const KEPT_NOTICES_PER_LEAD = 20
const RECENT_SESSIONS_LISTED = 20

/** A launch's conversation: its provider and session ID, and for Hatfield, whose IDs repeat across projects, its folder. */
function conversationOf(launch: LaunchStatus): string | undefined {
  const provider = launch.agent?.provider ?? launch.session?.provider
  if (!launch.session || !provider) return undefined
  return (
    conversationKey({ provider, providerSessionId: launch.session.id, cwd: launch.cwd }) ??
    undefined
  )
}

const refused = (id: number, error: MailError): Result => ({ type: 'result', id, ok: false, error })
const isProvider = (value: string): value is MailProvider =>
  value === 'claude' || value === 'hatfield'

/** Which launches are workers, whose they are, and the lead's requests that start, resume, stop and close them. */
export class Workers {
  readonly #mail: Mailroom
  #host: WorkerHost | undefined
  #closed: ClosedWorkers | undefined
  /** Open workers by launch ID. */
  readonly #exits = new Map<string, () => void>()
  readonly #closing = new Map<string, Promise<boolean>>()
  readonly #open = new Map<string, OpenWorker>()
  readonly #retired = new Map<string, { worker: OpenWorker; launch: LaunchStatus }>()
  readonly #ownership = new LeadOwnership()
  readonly #resuming = new Set<string>()
  #reading = false
  /** Starts and resumes in flight per lead session, so they count toward the cap before they open. */
  readonly #starting = new Map<string, number>()
  /** Notices for a lead whose pane is closed, by lead session, until its conversation is open again. */
  readonly #kept = new Map<string, string[]>()
  /** The conversation each user-started launch last reported, to notice its pane moving to another. */
  readonly #conversations = new Map<string, string>()
  /** The colour each lead with open workers shares with them. */
  readonly #groups = new Map<string, number>()
  /** Saved conversations being opened as workers, so two starts can't open one twice. */
  readonly #opening = new Set<string>()

  constructor(mail: Mailroom) {
    this.#mail = mail
  }

  use(host: WorkerHost): void {
    this.#host = host
    host.onReopened((launchId, conversation) => this.#reopened(launchId, conversation))
    this.#closed = new ClosedWorkers((records) => host.saveRecords(records))
  }

  async load(): Promise<void> {
    const host = this.#host
    const closed = this.#closed
    if (!host || !closed) return
    try {
      closed.load(await host.loadRecords())
    } catch (error) {
      console.error('Loading closed workers failed:', error)
    }
    for (const name of closed.names()) this.#mail.names.reserve(name)
  }

  /** The app is stopping: the workers still open close with it, and stay resumable. */
  async shelve(): Promise<void> {
    for (const [launchId, worker] of this.#open) {
      const name = this.#mail.names.known(launchId)
      if (name) this.#record(worker, name)
    }
    this.#open.clear()
    await this.#closed?.saved()
  }

  /** Whether the launch's lead stopped this turn. */
  stopped(launchId: string, turn: string): boolean {
    return this.#open.get(launchId)?.stoppedTurn === turn
  }

  /** The lead session of a worker launch; undefined for a launch the user started. */
  leadSessionOf(launchId: string): string | undefined {
    return this.#open.get(launchId)?.lead
  }

  /** The notice a worker's conversation needs before its first message from its lead, when it never saw the worker prompt; given once. */
  briefing(recipient: string, sender: string): string | undefined {
    const worker = this.#open.get(recipient)
    if (!worker || worker.briefed) return undefined
    if (this.leadLaunch(worker.lead, this.#mail.live())?.launchId !== sender) return undefined
    worker.briefed = true
    return workerJoinedNotice(this.#mail.names.of(sender))
  }

  /** The open launch of a lead's conversation, if any. */
  leadLaunch(lead: string, live: LaunchStatus[]): LaunchStatus | undefined {
    const owner = this.#ownership.owner(lead, this.#leadLaunches(live))
    return live.find((launch) => launch.launchId === owner)
  }

  #leadLaunches(live: LaunchStatus[]) {
    return live
      .filter((launch) => !this.#open.has(launch.launchId))
      .map((launch) => ({
        launchId: launch.launchId,
        conversation: conversationOf(launch),
        resumed:
          launch.resumedSessionId !== undefined && launch.resumedSessionId === launch.session?.id
      }))
  }

  /** User-started peers see each other and their own workers; a worker sees its lead and its lead's other workers. */
  sees(caller: string, launch: LaunchStatus, live: LaunchStatus[]): boolean {
    if (launch.launchId === caller) return true
    const own = this.#open.get(caller)
    const other = this.#open.get(launch.launchId)
    if (own)
      return other
        ? other.lead === own.lead
        : this.leadLaunch(own.lead, live)?.launchId === launch.launchId
    return !other || this.leadLaunch(other.lead, live)?.launchId === caller
  }

  describe(
    launch: LaunchStatus,
    caller: string | undefined,
    live: LaunchStatus[]
  ): Pick<MailAgent, 'worker' | 'lead' | 'yours'> {
    const worker = this.#open.get(launch.launchId)
    if (!worker) return { worker: false, lead: null, yours: false }
    const lead = this.leadLaunch(worker.lead, live)
    return {
      worker: true,
      lead: lead ? this.#mail.names.of(lead.launchId) : null,
      yours: caller !== undefined && !this.#open.has(caller) && lead?.launchId === caller
    }
  }

  /** The colour a launch shows: a lead with open workers and those workers share one. */
  group(launch: LaunchStatus): number | null {
    const worker = this.#open.get(launch.launchId)
    const lead = worker ? worker.lead : conversationOf(launch)
    const leading = new Set([...this.#open.values()].map((open) => open.lead))
    if (!lead || !leading.has(lead)) return null
    for (const key of this.#groups.keys()) if (!leading.has(key)) this.#groups.delete(key)
    const known = this.#groups.get(lead)
    if (known !== undefined) return known
    const used = new Set(this.#groups.values())
    const free = Array.from({ length: PEER_GROUP_COUNT }, (_, index) => index).find(
      (index) => !used.has(index)
    )
    const group = free ?? this.#groups.size % PEER_GROUP_COUNT
    this.#groups.set(lead, group)
    return group
  }

  closedOf(caller: string): MailClosedWorker[] {
    const session = this.#open.has(caller)
      ? undefined
      : this.#conversationOf(caller, this.#mail.live())
    if (
      !session ||
      !this.#closed ||
      this.leadLaunch(session, this.#mail.live())?.launchId !== caller
    )
      return []
    return this.#closed
      .of(session)
      .map(({ name, provider, folder }) => ({ name, provider, folder }))
  }

  /** The folder names a lead can start workers in; undefined for a worker or while workers are off. */
  foldersFor(caller: string): Promise<string[]> | undefined {
    const host = this.#host
    if (!host || host.cap() <= 0 || this.#open.has(caller)) return undefined
    return host.folders().then((folders) => folders.map((folder) => folder.name))
  }

  /** Saved conversations a lead can open with start_worker: in its folders, not open, nobody's worker. */
  async recentFor(caller: string): Promise<MailRecentSession[]> {
    const host = this.#host
    if (!host || host.cap() <= 0 || this.#open.has(caller)) return []
    const live = this.#mail.live()
    const recent: MailRecentSession[] = []
    for (const saved of await host.recent()) {
      const { folder, provider, sessionId } = saved
      if (!folder || this.#claimed(provider, sessionId, folder.path, live) !== undefined) continue
      recent.push({
        session: sessionId,
        provider,
        folder: folder.name,
        title: saved.title,
        lastActivity: new Date(saved.lastModified).toISOString()
      })
      if (recent.length === RECENT_SESSIONS_LISTED) break
    }
    return recent
  }

  observe(launchId: string, event: StatusEvent): void {
    const worker = this.#open.get(launchId)
    if (!worker) {
      this.#followed(launchId)
      this.#returned(launchId)
      return
    }
    if (worker.expects !== undefined && event.sessionId !== worker.expects) return
    worker.expects = undefined
    if (worker.sessionId !== undefined && event.sessionId !== worker.sessionId) {
      worker.briefed = false
      worker.observation = new WorkerObservation()
    }
    if (worker.observedEpoch !== undefined && worker.observedEpoch !== event.sessionEpoch)
      worker.observation = new WorkerObservation()
    worker.observedEpoch = event.sessionEpoch
    const current = this.#mail.snapshot().find((entry) => entry.launchId === launchId)
    if (current) worker.lastLaunch = current
    worker.sessionId = event.sessionId
    const observation = (worker.observation ??= new WorkerObservation())
    const baseline = event.kind === 'session.snapshot' && !worker.seen
    const previousNotice = observation.lastNotice
    const notice = observation.observe(
      event,
      this.#mail.names.of(launchId),
      this.#mail.queued(launchId),
      !observation.capabilities.includes('turn.ended')
    )
    if (event.kind === 'session.snapshot') worker.seen = true
    if (baseline) observation.lastNotice = previousNotice
    if (notice && !baseline && !worker.closedByLead) this.#tellLead(worker.lead, notice)
  }

  observedState(launchId: string): MailAgent['state'] | undefined {
    const observation = this.#open.get(launchId)?.observation
    return observation?.state
  }

  /** Keeps a closed worker resumable and tells its lead, unless the lead closed it. */
  closed(launchId: string, name: string | undefined, reason?: string, error?: string): void {
    this.#conversations.delete(launchId)
    const worker = this.#open.get(launchId)
    if (!worker || !name) return
    const launch =
      this.#mail.snapshot().find((entry) => entry.launchId === launchId) ?? worker.lastLaunch
    if (launch) this.#retired.set(name, { worker, launch: { ...launch, process: 'exited' } })
    this.#open.delete(launchId)
    this.#mail.names.reserve(name)
    const { lead, sessionId } = worker
    this.#record(worker, name)
    const kept = new Set(this.#closed?.names() ?? [])
    for (const retired of this.#retired.keys())
      if (!kept.has(retired) && !this.#resuming.has(retired)) this.#retired.delete(retired)
    this.#exits.get(launchId)?.()
    this.#mail.changed()
    const observation = (worker.observation ??= new WorkerObservation())
    observation.closed(reason, error)
    if (!worker.closedByLead && !observation.endNotified) {
      const notice = `${workerClosedNotice(name, sessionId !== undefined)} Exit: ${observation.exitReason ?? 'not reported'}. Last reported error: ${reportedText(observation.lastError)}`
      observation.lastNotice = notice
      this.#tellLead(lead, notice)
    }
  }

  async start(caller: string, request: Request<'start'>): Promise<Result> {
    const lead = this.#asLead(caller)
    if (typeof lead === 'string') return refused(request.id, lead)
    if (lead.host.cap() <= 0) return refused(request.id, 'workers-off')
    const { provider } = request
    if (!isProvider(provider)) return refused(request.id, 'unknown-provider')
    const folder = (await lead.host.folders()).find((entry) => entry.name === request.folder)
    if (!folder) return refused(request.id, 'unknown-folder')
    let session: string | undefined
    if (request.session !== undefined) {
      const saved = await this.#saved(lead, provider, folder.path, request.session)
      if (saved.error) return refused(request.id, saved.error)
      session = saved.sessionId
    }
    const opening =
      session === undefined
        ? undefined
        : conversationKey({ provider, providerSessionId: session, cwd: folder.path })
    if (!this.#reserve(lead.session, lead.host.cap())) return refused(request.id, 'cap-reached')
    if (opening) this.#opening.add(opening)
    const name = this.#mail.names.issue()
    try {
      const leadName = this.#mail.names.of(caller)
      return await this.#launch(
        request.id,
        lead,
        name,
        {
          lead: caller,
          provider,
          folder,
          ...(session === undefined
            ? { prompt: workerPrompt(request.prompt, leadName) }
            : // The conversation never saw a worker's first prompt: it is told what it now is.
              { resume: session, prompt: resumedWorkerPrompt(request.prompt, leadName) }),
          ...options(request)
        },
        session
      )
    } finally {
      if (opening) this.#opening.delete(opening)
      this.#release(lead.session)
    }
  }

  async resume(caller: string, request: Request<'resume'>): Promise<Result> {
    const lead = this.#asLead(caller)
    if (typeof lead === 'string') return refused(request.id, lead)
    if (lead.host.cap() <= 0) return refused(request.id, 'workers-off')
    const folders = await lead.host.folders()
    const record = this.#closed?.find(lead.session, request.name.trim().toLowerCase())
    if (!record) return refused(request.id, 'unknown-worker')
    // The same folder, not one of the same name: a conversation ID means another conversation elsewhere.
    const folder = folders.find((entry) => entry.path === record.path)
    if (!folder) return refused(request.id, 'unknown-folder')
    if (!this.#reserve(lead.session, lead.host.cap())) return refused(request.id, 'cap-reached')
    // Taken out while it opens, so a second resume of the same worker can't start it twice.
    this.#resuming.add(record.name)
    this.#closed?.remove(record)
    try {
      const result = await this.#launch(
        request.id,
        lead,
        record.name,
        {
          lead: caller,
          provider: record.provider,
          folder,
          resume: record.sessionId,
          ...(request.prompt === undefined
            ? {}
            : { prompt: resumedWorkerPrompt(request.prompt, this.#mail.names.of(caller)) }),
          // Without them the conversation keeps its own, which the user may have changed in its pane.
          ...options(request)
        },
        record.sessionId
      )
      if (!result.ok) this.#closed?.add(record)
      return result
    } finally {
      this.#resuming.delete(record.name)
      this.#release(lead.session)
    }
  }

  async read(caller: string, request: Request<'read'>): Promise<Result> {
    const lead = this.#asLead(caller)
    if (typeof lead === 'string') return refused(request.id, lead)
    const name = request.name.trim().toLowerCase()
    const target =
      this.#mail.snapshot().find((launch) => this.#mail.names.known(launch.launchId) === name) ??
      this.#retired.get(name)?.launch
    if (!target) return refused(request.id, 'unknown-worker')
    const worker = this.#open.get(target.launchId) ?? this.#retired.get(name)?.worker
    if (!worker || worker.lead !== lead.session) return refused(request.id, 'not-your-worker')
    if (this.#reading) return refused(request.id, 'rate-limited')
    this.#reading = true
    try {
      return await this.#readView(name, worker, target, request)
    } finally {
      this.#reading = false
    }
  }

  async #readView(
    name: string,
    worker: OpenWorker,
    target: LaunchStatus,
    request: Request<'read'>
  ): Promise<Result> {
    const observation = (worker.observation ??= new WorkerObservation())
    const { reply: stored, replyTurn, replyReason, replyLengthKnown, transcript } = observation
    const session = worker.sessionId
    const view = request.view ?? 'status'
    const telemetry = target.session?.telemetry
    const result = (reading: WorkerRead | null): Result =>
      reading
        ? { type: 'result', id: request.id, ok: true, worker: name, reading }
        : refused(request.id, 'invalid')
    if (view === 'transcript') {
      if (transcript && session)
        return result(
          await readWorkerTranscript(
            transcript,
            worker.provider,
            session,
            target.cwd,
            request.includeToolOutput ?? false,
            request.cursor,
            request.limit ?? 4000,
            target.claudeConfigDir
          )
        )
      return result({
        view,
        content: 'Provider does not report a transcript location.',
        nextCursor: null,
        totalLength: null,
        incomplete: true
      })
    }
    if (view === 'reply') {
      let reply = stored?.text ?? null
      let total = replyLengthKnown ? (stored?.totalLength ?? null) : null
      let generation = ''
      if (
        (!stored || stored.truncated) &&
        transcript &&
        session &&
        replyTurn &&
        replyReason === 'completed' &&
        worker.provider === 'hatfield'
      ) {
        const recovered = await readHatfieldReply(transcript, session, target.cwd, replyTurn)
        if (recovered !== null) {
          reply = recovered.text
          total = scalarLength(recovered.text)
          generation = recovered.generation
        }
      }
      return result(
        readPage(
          view,
          reply ?? 'Provider does not report a reply; no turn-bound transcript reply is available.',
          request.cursor,
          request.limit ?? 4000,
          total,
          `${session ?? ''}:${replyTurn ?? ''}:${generation}`
        )
      )
    }
    const state = target.process === 'exited' ? 'closed' : this.#mail.state(target)
    const events = [
      'turn.ended',
      'input.requested',
      'input.resolved',
      'prompt.submitted',
      'session.ended',
      'session.transcript'
    ]
    const content = JSON.stringify({
      state,
      running: state === 'working' || state === 'needs-input' ? (telemetry?.tool ?? null) : null,
      turnElapsedMs:
        observation.turnStartedAt === null ? null : Date.now() - observation.turnStartedAt,
      contextUsed: null,
      model: null,
      cwd: target.cwd,
      lastNotice:
        observation.lastNotice === null ? null : scalarSlice(observation.lastNotice, 0, 500)?.text,
      lastNoticeLength:
        observation.lastNotice === null ? null : scalarLength(observation.lastNotice),
      reports: observation.capabilities,
      unavailable: [
        'contextUsed',
        'model',
        ...events.filter((event) => !observation.capabilities.includes(event)),
        ...(observation.input?.prompt === null ? ['input.prompt'] : []),
        ...(observation.input?.tool === null ? ['input.tool'] : []),
        ...(observation.lastError === null ? ['lastError'] : []),
        ...(stored === null ? ['reply'] : [])
      ],
      pendingWork: observation.pendingWork,
      exitReason: observation.exitReason,
      lastError:
        observation.lastError === null
          ? null
          : {
              text: scalarSlice(observation.lastError.text, 0, 500)?.text,
              totalLength: observation.lastError.totalLength,
              truncated:
                observation.lastError.truncated || scalarLength(observation.lastError.text) > 500
            },
      inputCount: observation.inputCount,
      inputOverflow: observation.inputOverflow,
      input: observation.input && {
        inputType: observation.input.inputType,
        tool: observation.input.tool,
        requestId: observation.input.requestId,
        promptAvailable: observation.input.prompt !== null
      }
    })
    return result(readPage(view, content, request.cursor, scalarLength(content)))
  }

  async stopOrClose(caller: string, request: Request<'stop' | 'close'>): Promise<Result> {
    const lead = this.#asLead(caller)
    if (typeof lead === 'string') return refused(request.id, lead)
    const name = request.name.trim().toLowerCase()
    const target = this.#mail
      .live()
      .find((launch) => this.#mail.names.known(launch.launchId) === name)
    const worker = target && this.#open.get(target.launchId)
    if (!target || (worker && worker.lead !== lead.session))
      return refused(request.id, 'unknown-worker')
    if (!worker) return refused(request.id, 'not-your-worker')
    if (request.type === 'stop') {
      if (this.#mail.state(target) !== 'working' || worker.observation?.turnStartedAt === null)
        return refused(request.id, 'not-working')
      const turn = target.session?.telemetry?.turn
      try {
        await lead.host.stopTurn(target.launchId)
      } catch (error) {
        return gone(request.id, error)
      }
      if (turn?.status === 'working') {
        worker.stoppedTurn = turn.id
        const notice = (worker.observation ??= new WorkerObservation()).cancelled(turn.id, name)
        if (notice) this.#tellLead(worker.lead, notice)
        this.#mail.changed()
      }
    } else {
      let closed: boolean
      try {
        closed = await this.#close(lead.host, target.launchId, worker)
      } catch (error) {
        return gone(request.id, error)
      }
      if (!closed) return refused(request.id, 'pinned')
    }
    return { type: 'result', id: request.id, ok: true, worker: name }
  }

  /** The saved conversation a start opens, or why it can't: it must be the lead's to take, in the folder and provider asked for. */
  async #saved(
    lead: { host: WorkerHost; session: string },
    provider: MailProvider,
    path: string,
    requested: string
  ): Promise<{ error: MailError; sessionId?: never } | { error?: never; sessionId: string }> {
    let saved: Awaited<ReturnType<WorkerHost['recent']>>
    try {
      saved = await lead.host.recent(requested)
    } catch (error) {
      console.error('Reading Recent history failed:', error)
      return { error: 'unknown-session' }
    }
    if (saved.length === 0) return { error: 'unknown-session' }
    const match = saved.find((entry) => entry.provider === provider && entry.folder?.path === path)
    if (!match) return { error: 'session-elsewhere' }
    const claim = this.#claimed(provider, match.sessionId, path, this.#mail.live())
    if (!claim) return { sessionId: match.sessionId }
    if (claim.lead !== undefined && claim.lead !== lead.session)
      return { error: 'session-other-lead' }
    return { error: claim.open ? 'session-open' : 'session-closed-worker' }
  }

  /** Whether a conversation is open in a pane or opening, and the lead whose open or closed worker it is. */
  #claimed(
    provider: MailProvider,
    sessionId: string,
    path: string,
    live: LaunchStatus[]
  ): { open: boolean; lead?: string } | undefined {
    const worker = [...this.#open.values()].find(
      (entry) =>
        entry.provider === provider &&
        entry.path === path &&
        (entry.sessionId === sessionId || entry.expects === sessionId)
    )
    if (worker) return { open: true, lead: worker.lead }
    const key = conversationKey({ provider, providerSessionId: sessionId, cwd: path })
    if (
      key !== null &&
      (this.#opening.has(key) || live.some((launch) => conversationOf(launch) === key))
    )
      return { open: true }
    const record = this.#closed?.ofConversation(provider, sessionId, path)
    return record && { open: false, lead: record.lead }
  }

  async #launch(
    id: number,
    lead: { host: WorkerHost; session: string },
    name: string,
    launch: WorkerLaunch,
    sessionId?: string
  ): Promise<Result> {
    let launchId: string
    try {
      launchId = await lead.host.launch(launch)
    } catch (error) {
      console.error('Opening a worker failed:', error)
      return refused(id, 'launch-failed')
    }
    this.#mail.names.assign(launchId, name)
    if (launch.prompt !== undefined) this.#mail.rememberDelivery(launchId, launch.prompt)
    const worker: OpenWorker = {
      lead: lead.session,
      provider: launch.provider,
      folder: launch.folder.name,
      path: launch.folder.path,
      sessionId,
      expects: sessionId,
      seen: sessionId === undefined,
      stoppedTurn: undefined,
      closedByLead: false,
      briefed: sessionId === undefined || launch.prompt !== undefined,
      observation:
        this.#retired.get(name)?.worker.observation?.retained() ?? new WorkerObservation()
    }
    this.#open.set(launchId, worker)
    this.#mail.changed()
    const status = this.#mail.snapshot().find((entry) => entry.launchId === launchId)
    if (status?.session) {
      worker.sessionId = status.session.id
      this.#settle(launchId, status)
    }
    // A pane that closed before the launch was handed back is closed now.
    if (status?.process !== 'active') {
      this.closed(launchId, name)
      this.#mail.names.release(launchId)
    }
    return { type: 'result', id, ok: true, worker: name }
  }

  #settle(launchId: string, status: LaunchStatus): void {
    const session = status.session
    if (!session?.telemetry) return
    this.observe(launchId, {
      version: 1,
      kind: 'session.snapshot',
      launchId,
      eventId: 'snapshot',
      sequence: session.epoch,
      sessionEpoch: session.epoch,
      sessionId: session.id,
      provider: session.provider,
      ...session.telemetry
    })
  }

  #tellLead(session: string, text: string): void {
    const lead = this.leadLaunch(session, this.#mail.live())
    if (lead) this.#mail.tell(lead.launchId, text)
    else
      this.#kept.set(
        session,
        [...(this.#kept.get(session) ?? []), text].slice(-KEPT_NOTICES_PER_LEAD)
      )
  }

  /** Workers belong to the pane that started them: when it moves to another conversation (a cleared or switched session), they follow, unless the old conversation is open in another pane. */
  #followed(launchId: string): void {
    const live = this.#mail.live()
    const to = this.#conversationOf(launchId, live)
    const from = this.#ownership.conversation(launchId) ?? this.#conversations.get(launchId)
    if (to) this.#conversations.set(launchId, to)
    if (!from || !to || from === to) return
    if (!this.#ownership.move(from, to, launchId)) return
    for (const worker of this.#open.values()) if (worker.lead === from) worker.lead = to
    for (const { worker } of this.#retired.values()) if (worker.lead === from) worker.lead = to
    this.#closed?.moveLead(from, to)
    const group = this.#groups.get(from)
    this.#groups.delete(from)
    if (group !== undefined) this.#groups.set(to, group)
    const kept = this.#kept.get(from)
    this.#kept.delete(from)
    if (kept) this.#kept.set(to, [...(this.#kept.get(to) ?? []), ...kept])
    this.#mail.changed()
  }

  /** A lead's conversation is open: it gets the notices kept for it. */
  #returned(launchId: string): void {
    const lead = this.#conversationOf(launchId, this.#mail.live())
    const kept = lead && this.#kept.get(lead)
    if (!lead || !kept || this.leadLaunch(lead, this.#mail.live())?.launchId !== launchId) return
    this.#kept.delete(lead)
    for (const text of kept) this.#mail.tell(launchId, text)
  }

  #asLead(caller: string): MailError | { host: WorkerHost; session: string } {
    if (this.#open.has(caller)) return 'not-a-lead'
    const host = this.#host
    if (!host) return 'workers-off'
    const session = this.#conversationOf(caller, this.#mail.live())
    if (!session) return 'no-session'
    const owner = this.leadLaunch(session, this.#mail.live())
    if (owner && owner.launchId !== caller) return 'ownership-conflict'
    const hasWorkers =
      [...this.#open.values()].some((worker) => worker.lead === session) ||
      (this.#closed?.of(session).length ?? 0) > 0
    return this.#ownership.claim(session, caller, this.#leadLaunches(this.#mail.live()), hasWorkers)
      ? { host, session }
      : 'not-a-lead'
  }

  #conversationOf(launchId: string, live: LaunchStatus[]): string | undefined {
    const launch = live.find((entry) => entry.launchId === launchId)
    return launch && conversationOf(launch)
  }

  /** A closed worker's conversation reopened in its folder outside resume_worker, as the app does for its pane after a restart: it is that worker again, before its program starts. */
  #reopened(
    launchId: string,
    { provider, sessionId, cwd }: { provider: MailProvider; sessionId: string; cwd: string }
  ): void {
    const record = this.#closed?.ofConversation(provider, sessionId, cwd)
    if (!record || this.#open.has(launchId)) return
    this.#closed?.remove(record)
    this.#mail.names.assign(launchId, record.name)
    this.#open.set(launchId, {
      lead: record.lead,
      provider,
      folder: record.folder,
      path: record.path,
      sessionId,
      expects: sessionId,
      // It reopens on its last turn, which its lead already heard about.
      seen: false,
      stoppedTurn: undefined,
      closedByLead: false,
      briefed: false,
      observation:
        this.#retired.get(record.name)?.worker.observation?.retained() ?? new WorkerObservation()
    })
    this.#mail.changed()
  }

  /** Closes the worker's pane and waits for its exit, once however many closes ask; false when it stays open. */
  #close(host: WorkerHost, launchId: string, worker: OpenWorker): Promise<boolean> {
    const pending = this.#closing.get(launchId)
    if (pending) return pending
    const closing = (async () => {
      worker.closedByLead = true
      // The answer waits for the exit, so the lead can resume the worker as soon as it is told.
      const exited = new Promise<void>((resolve) => this.#exits.set(launchId, resolve))
      try {
        if (!(await host.closePane(launchId))) {
          worker.closedByLead = false
          return false
        }
        await exited
        return true
      } catch (error) {
        worker.closedByLead = false
        throw error
      } finally {
        this.#exits.delete(launchId)
        this.#closing.delete(launchId)
      }
    })()
    this.#closing.set(launchId, closing)
    return closing
  }

  #record(worker: OpenWorker, name: string): void {
    const { lead, provider, folder, path, sessionId } = worker
    if (sessionId) this.#closed?.add({ lead, name, provider, sessionId, folder, path })
  }

  #reserve(session: string, cap: number): boolean {
    // A worker being closed keeps its slot until it is gone: the close may yet be refused.
    const open = [...this.#open.values()].filter((worker) => worker.lead === session).length
    const starting = this.#starting.get(session) ?? 0
    if (open + starting >= cap) return false
    this.#starting.set(session, starting + 1)
    return true
  }

  #release(session: string): void {
    const starting = (this.#starting.get(session) ?? 1) - 1
    if (starting > 0) this.#starting.set(session, starting)
    else this.#starting.delete(session)
  }
}

/** The pane went away under a stop or close: to the lead the worker no longer exists. */
function gone(id: number, error: unknown): Result {
  console.error('Reaching a worker pane failed:', error)
  return refused(id, 'unknown-worker')
}

function options(request: { model?: string; reasoning?: string }) {
  return {
    ...(request.model === undefined ? {} : { model: request.model }),
    ...(request.reasoning === undefined ? {} : { reasoning: request.reasoning })
  }
}
