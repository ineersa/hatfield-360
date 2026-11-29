import type { AgentStatusServer } from '../agent-status/status-server'
import type { StatusEvent } from '../agent-status/status-protocol'
import type {
  MailAgent,
  MailClosedWorker,
  MailError,
  MailProvider,
  MailReply,
  MailRequest
} from './agent-mail-protocol'
import { ClosedWorkers } from './closed-workers'
import type { MailNames } from './mail-names'
import type { WorkerHost, WorkerLaunch } from './worker-host'
import {
  turnCompletedNotice,
  turnFailedNotice,
  workerClosedNotice,
  workerPrompt
} from './worker-notices'

export type LaunchStatus = ReturnType<AgentStatusServer['snapshot']>[number]
export type Result = Extract<MailReply, { type: 'result' }>
type Turn = Extract<StatusEvent, { kind: 'session.snapshot' }>['turn']
type Request<T extends MailRequest['type']> = Extract<MailRequest, { type: T }>

type OpenWorker = {
  /** The lead's provider session ID, so the link outlives the lead's launch. */
  lead: string
  provider: MailProvider
  folder: string
  sessionId: string | undefined
  /** Whether a status event has been seen, so a turn already over when it opened isn't reported. */
  seen: boolean
  /** The last turn whose end the lead was told about. */
  settledTurn: string | undefined
  /** The turn its lead stopped: an interrupted turn isn't reported as over, so it would stay working. */
  stoppedTurn: string | undefined
  closedByLead: boolean
}

type Mailroom = {
  names: MailNames
  live: () => LaunchStatus[]
  snapshot: () => LaunchStatus[]
  state: (launch: LaunchStatus) => MailAgent['state']
  /** Queues an app notice for a launch. */
  tell: (launchId: string, text: string) => void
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
  readonly #open = new Map<string, OpenWorker>()
  /** Starts and resumes in flight per lead session, so they count toward the cap before they open. */
  readonly #starting = new Map<string, number>()

  constructor(mail: Mailroom) {
    this.#mail = mail
  }

  use(host: WorkerHost): void {
    this.#host = host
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
    for (const [launchId, { lead, provider, folder, sessionId }] of this.#open) {
      const name = this.#mail.names.known(launchId)
      if (name && sessionId) this.#closed?.add({ lead, name, provider, sessionId, folder })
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

  /** The open launch of a lead's conversation, if any. */
  leadLaunch(session: string, live: LaunchStatus[]): LaunchStatus | undefined {
    return live.find((launch) => !this.#open.has(launch.launchId) && launch.session?.id === session)
  }

  /** User-started peers see each other and their own workers; a worker sees its lead and its lead's other workers. */
  sees(caller: string, launch: LaunchStatus, live: LaunchStatus[]): boolean {
    if (launch.launchId === caller) return true
    const own = this.#open.get(caller)
    const other = this.#open.get(launch.launchId)
    if (own) return other ? other.lead === own.lead : launch.session?.id === own.lead
    return !other || other.lead === this.#sessionOf(caller, live)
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
      yours:
        caller !== undefined &&
        !this.#open.has(caller) &&
        this.#sessionOf(caller, live) === worker.lead
    }
  }

  closedOf(caller: string): MailClosedWorker[] {
    const session = this.#open.has(caller) ? undefined : this.#sessionOf(caller, this.#mail.live())
    if (!session || !this.#closed) return []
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

  observe(launchId: string, event: StatusEvent): void {
    const worker = this.#open.get(launchId)
    if (!worker) return
    worker.sessionId = event.sessionId
    if (event.kind === 'session.snapshot') this.#settle(launchId, worker, event.turn)
  }

  /** Keeps a closed worker resumable and tells its lead, unless the lead closed it. */
  closed(launchId: string, name: string | undefined): void {
    const worker = this.#open.get(launchId)
    if (!worker || !name) return
    this.#open.delete(launchId)
    this.#mail.names.reserve(name)
    const { lead, provider, folder, sessionId } = worker
    if (sessionId) this.#closed?.add({ lead, name, provider, sessionId, folder })
    if (!worker.closedByLead)
      this.#tellLead(lead, workerClosedNotice(name, sessionId !== undefined))
  }

  async start(caller: string, request: Request<'start'>): Promise<Result> {
    const lead = this.#asLead(caller)
    if (typeof lead === 'string') return refused(request.id, lead)
    if (lead.host.cap() <= 0) return refused(request.id, 'workers-off')
    const { provider } = request
    if (!isProvider(provider)) return refused(request.id, 'unknown-provider')
    const folder = (await lead.host.folders()).find((entry) => entry.name === request.folder)
    if (!folder) return refused(request.id, 'unknown-folder')
    if (!this.#reserve(lead.session, lead.host.cap())) return refused(request.id, 'cap-reached')
    const name = this.#mail.names.issue()
    try {
      return await this.#launch(request.id, lead, name, {
        lead: caller,
        provider,
        folder,
        prompt: workerPrompt(request.prompt),
        ...options(request)
      })
    } finally {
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
    const folder = folders.find((entry) => entry.name === record.folder)
    if (!folder) return refused(request.id, 'unknown-folder')
    if (!this.#reserve(lead.session, lead.host.cap())) return refused(request.id, 'cap-reached')
    // Taken out while it opens, so a second resume of the same worker can't start it twice.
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
          ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
          ...options(request)
        },
        record.sessionId
      )
      if (!result.ok) this.#closed?.add(record)
      return result
    } finally {
      this.#release(lead.session)
    }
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
      if (this.#mail.state(target) !== 'working') return refused(request.id, 'not-working')
      await lead.host.stopTurn(target.launchId)
      worker.stoppedTurn = target.session?.telemetry?.turn?.id
    } else {
      worker.closedByLead = true
      try {
        await lead.host.closePane(target.launchId)
      } catch (error) {
        worker.closedByLead = false
        throw error
      }
    }
    return { type: 'result', id: request.id, ok: true, worker: name }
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
    const worker: OpenWorker = {
      lead: lead.session,
      provider: launch.provider,
      folder: launch.folder.name,
      sessionId,
      seen: false,
      settledTurn: undefined,
      stoppedTurn: undefined,
      closedByLead: false
    }
    this.#open.set(launchId, worker)
    const status = this.#mail.snapshot().find((entry) => entry.launchId === launchId)
    if (status?.session) {
      worker.sessionId = status.session.id
      this.#settle(launchId, worker, status.session.telemetry?.turn ?? null)
    }
    // A pane that closed before the launch was handed back is closed now.
    if (status?.process !== 'active') {
      this.closed(launchId, name)
      this.#mail.names.release(launchId)
    }
    return { type: 'result', id, ok: true, worker: name }
  }

  #settle(launchId: string, worker: OpenWorker, turn: Turn): void {
    const first = !worker.seen
    worker.seen = true
    if (!turn || (turn.status !== 'completed' && turn.status !== 'failed')) return
    if (turn.id === worker.settledTurn) return
    worker.settledTurn = turn.id
    if (first) return
    const name = this.#mail.names.of(launchId)
    this.#tellLead(
      worker.lead,
      turn.status === 'completed'
        ? turnCompletedNotice(name, turn.response)
        : turnFailedNotice(name)
    )
  }

  #tellLead(session: string, text: string): void {
    const lead = this.leadLaunch(session, this.#mail.live())
    if (lead) this.#mail.tell(lead.launchId, text)
  }

  #asLead(caller: string): MailError | { host: WorkerHost; session: string } {
    if (this.#open.has(caller)) return 'not-a-lead'
    const host = this.#host
    if (!host) return 'workers-off'
    const session = this.#sessionOf(caller, this.#mail.live())
    return session ? { host, session } : 'no-session'
  }

  #sessionOf(launchId: string, live: LaunchStatus[]): string | undefined {
    return live.find((launch) => launch.launchId === launchId)?.session?.id
  }

  #reserve(session: string, cap: number): boolean {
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

function options(request: { model?: string; reasoning?: string }) {
  return {
    ...(request.model === undefined ? {} : { model: request.model }),
    ...(request.reasoning === undefined ? {} : { reasoning: request.reasoning })
  }
}
