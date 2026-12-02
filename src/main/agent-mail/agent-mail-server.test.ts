import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentStatusServer } from '../agent-status/status-server'
import { MAIL_APP_SENDER, MAIL_UNREAD_TTL_MS } from './agent-mail-protocol'
import { AgentMailServer } from './agent-mail-server'
import type { SavedConversation, WorkerHost, WorkerLaunch, WorkerRecord } from './worker-host'
import { COPY_NOTE, resumedWorkerPrompt, workerJoinedNotice } from './worker-notices'

type Line = Record<string, unknown>

async function connectClient(path: string) {
  const socket = createConnection(path)
  await once(socket, 'connect')
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
  return {
    socket,
    send: (value: unknown) => socket.write(`${JSON.stringify(value)}\n`),
    next: async (): Promise<Line> => {
      const line = await lines.next()
      if (line.done) throw new Error('Mail connection closed')
      const value: unknown = JSON.parse(line.value)
      if (typeof value !== 'object' || value === null)
        throw new Error(`Not an object: ${line.value}`)
      return { ...value }
    }
  }
}

describe.skipIf(process.platform === 'win32')('agent mail socket', () => {
  const cleanups: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  })

  async function setup() {
    const status = new AgentStatusServer()
    const mail = new AgentMailServer(status)
    const dir = await mkdtemp(join(tmpdir(), 'h360-mail-test-'))
    cleanups.push(
      () => rm(dir, { recursive: true, force: true }),
      () => status.stop(),
      () => mail.stop()
    )
    await status.start()
    const path = await mail.start(dir)
    if (!path) throw new Error('Expected a Unix socket')
    const launch = (project: string) =>
      status.registerLaunch({
        terminalId: project,
        cwd: `/work/${project}`,
        agent: { provider: 'claude', project }
      })
    const agent = async (
      credential: { launchId: string; token: string },
      options: { receive?: false } = {}
    ) => {
      const client = await connectClient(path)
      cleanups.push(async () => client.socket.destroy())
      client.send({
        type: 'hello',
        launchId: credential.launchId,
        token: credential.token,
        ...options
      })
      const hello = await client.next()
      if (hello.ok !== true || typeof hello.name !== 'string')
        throw new Error(`Hello refused: ${JSON.stringify(hello)}`)
      return { ...client, name: hello.name }
    }
    return { status, mail, path, launch, agent }
  }

  it('refuses a connection without a live launch credential', async () => {
    const { path, launch, status } = await setup()
    const alpha = launch('alpha')
    const wrong = await connectClient(path)
    wrong.send({ type: 'hello', launchId: alpha.launchId, token: 'f'.repeat(alpha.token.length) })
    expect(await wrong.next()).toEqual({ type: 'hello', ok: false, error: 'unauthorized' })
    const early = await connectClient(path)
    early.send({ type: 'agents', id: 1 })
    expect(await early.next()).toEqual({ type: 'hello', ok: false, error: 'invalid' })
    status.markExited(alpha.launchId)
    const exited = await connectClient(path)
    exited.send({ type: 'hello', launchId: alpha.launchId, token: alpha.token })
    expect(await exited.next()).toEqual({ type: 'hello', ok: false, error: 'unauthorized' })
  })

  it('lists the open agents and delivers a message to a connected one by name', async () => {
    const { launch, agent } = await setup()
    const alpha = await agent(launch('alpha'))
    const beta = await agent(launch('beta'))
    alpha.send({ type: 'agents', id: 1 })
    expect(await alpha.next()).toEqual({
      type: 'result',
      id: 1,
      ok: true,
      agents: [
        {
          name: alpha.name,
          provider: 'claude',
          project: 'alpha',
          cwd: '/work/alpha',
          title: null,
          state: 'starting',
          receiving: true,
          you: true,
          worker: false,
          lead: null,
          yours: false
        },
        {
          name: beta.name,
          provider: 'claude',
          project: 'beta',
          cwd: '/work/beta',
          title: null,
          state: 'starting',
          receiving: true,
          you: false,
          worker: false,
          lead: null,
          yours: false
        }
      ]
    })
    alpha.send({
      type: 'send',
      id: 2,
      to: ` ${beta.name.toUpperCase()} `,
      text: 'What is the secret word?'
    })
    const sent = await alpha.next()
    expect(sent).toMatchObject({ type: 'result', id: 2, ok: true, delivered: true })
    expect(await beta.next()).toMatchObject({
      type: 'mail',
      message: {
        id: sent.messageId,
        from: alpha.name,
        text: 'What is the secret word?',
        replyTo: null
      }
    })
    beta.send({ type: 'send', id: 1, to: alpha.name, text: 'MANGO', replyTo: sent.messageId })
    expect(await beta.next()).toMatchObject({ type: 'result', id: 1, ok: true, delivered: true })
    expect(await alpha.next()).toMatchObject({
      type: 'mail',
      message: { from: beta.name, text: 'MANGO', replyTo: sent.messageId }
    })
    alpha.send({ type: 'send', id: 3, to: 'nobody', text: 'hi' })
    expect(await alpha.next()).toEqual({
      type: 'result',
      id: 3,
      ok: false,
      error: 'unknown-recipient'
    })
    alpha.send({ type: 'send', id: 4, to: alpha.name, text: 'hi' })
    expect(await alpha.next()).toEqual({ type: 'result', id: 4, ok: false, error: 'self' })
    alpha.send({ type: 'send', id: 5, to: beta.name, text: '   ' })
    expect(await alpha.next()).toEqual({ type: 'result', id: 5, ok: false, error: 'invalid' })
  })

  it("holds mail until the recipient connects, and returns what nobody read to its sender, and never reuses a closed agent's name", async () => {
    const { launch, agent, mail, status } = await setup()
    const alpha = await agent(launch('alpha'))
    const betaLaunch = launch('beta')
    const nameOf = (project: string) =>
      mail.roster().find((entry) => entry.project === project)?.name
    const beta = nameOf('beta')
    alpha.send({ type: 'send', id: 1, to: beta, text: 'held' })
    expect(await alpha.next()).toMatchObject({ type: 'result', id: 1, ok: true, delivered: false })
    const betaClient = await agent(betaLaunch)
    expect(await betaClient.next()).toMatchObject({
      type: 'mail',
      message: { from: alpha.name, text: 'held' }
    })

    launch('gamma')
    const gammaName = nameOf('gamma')
    alpha.send({ type: 'send', id: 2, to: gammaName, text: 'never read' })
    const unread = await alpha.next()
    expect(unread).toMatchObject({ ok: true, delivered: false })
    mail.expire(Date.now() + MAIL_UNREAD_TTL_MS)
    const expired = await alpha.next()
    expect(expired).toMatchObject({
      type: 'mail',
      message: { from: MAIL_APP_SENDER, replyTo: unread.messageId }
    })
    expect(JSON.stringify(expired)).toContain('did not read it within an hour')

    const deltaLaunch = launch('delta')
    const deltaName = nameOf('delta')
    alpha.send({ type: 'send', id: 3, to: deltaName, text: 'closing soon' })
    const closing = await alpha.next()
    status.revokeLaunch(deltaLaunch.launchId)
    const notice = await alpha.next()
    expect(notice).toMatchObject({
      type: 'mail',
      message: { from: MAIL_APP_SENDER, replyTo: closing.messageId }
    })
    expect(JSON.stringify(notice)).toContain('closed before reading it')
    expect(mail.roster().map((entry) => entry.project)).toEqual(['alpha', 'beta', 'gamma'])

    launch('epsilon')
    expect(nameOf('epsilon')).toMatch(/^[a-z]+-\d{3}$/)
    expect(nameOf('epsilon')).not.toBe(deltaName)
    alpha.send({ type: 'send', id: 4, to: deltaName, text: 'still there?' })
    expect(await alpha.next()).toEqual({
      type: 'result',
      id: 4,
      ok: false,
      error: 'unknown-recipient'
    })
  })
  it("lets a send-only connection list and send without taking its launch's mail", async () => {
    const { launch, agent, path } = await setup()
    const alphaLaunch = launch('alpha')
    const betaLaunch = launch('beta')
    const alpha = await agent(alphaLaunch)
    const alphaTool = await agent(alphaLaunch, { receive: false })
    expect(alphaTool.name).toBe(alpha.name)
    alphaTool.send({ type: 'agents', id: 1 })
    expect(await alphaTool.next()).toMatchObject({
      agents: [
        { name: alpha.name, receiving: true, you: true },
        { project: 'beta', receiving: false, you: false }
      ]
    })
    alphaTool.send({ type: 'send', id: 2, to: alpha.name, text: 'hi' })
    expect(await alphaTool.next()).toEqual({ type: 'result', id: 2, ok: false, error: 'self' })

    const betaTool = await agent(betaLaunch, { receive: false })
    alphaTool.send({ type: 'send', id: 3, to: betaTool.name, text: 'for beta' })
    expect(await alphaTool.next()).toMatchObject({ id: 3, ok: true, delivered: false })
    // A drained queue would arrive ahead of this result.
    betaTool.send({ type: 'send', id: 1, to: alpha.name, text: 'from beta' })
    expect(await betaTool.next()).toMatchObject({ id: 1, ok: true, delivered: true })
    expect(await alpha.next()).toMatchObject({
      type: 'mail',
      message: { from: betaTool.name, text: 'from beta' }
    })

    alphaTool.socket.end()
    await once(alphaTool.socket, 'close')
    betaTool.send({ type: 'send', id: 2, to: alpha.name, text: 'still there?' })
    expect(await betaTool.next()).toMatchObject({ id: 2, ok: true, delivered: true })
    expect(await alpha.next()).toMatchObject({ type: 'mail', message: { text: 'still there?' } })

    const beta = await agent(betaLaunch)
    expect(await beta.next()).toMatchObject({ type: 'mail', message: { text: 'for beta' } })

    const malformed = await connectClient(path)
    malformed.send({ type: 'hello', ...betaLaunch, receive: 'no' })
    expect(await malformed.next()).toEqual({ type: 'hello', ok: false, error: 'invalid' })
  })
  it('closes every connection of a launch when it closes, and all of them when stopping', async () => {
    const { launch, agent, path, status, mail } = await setup()
    const alphaLaunch = launch('alpha')
    const beta = await agent(launch('beta'))
    const alphaTool = await agent(alphaLaunch, { receive: false })
    const closed = once(alphaTool.socket, 'close')
    status.revokeLaunch(alphaLaunch.launchId)
    await closed
    beta.send({ type: 'agents', id: 1 })
    expect(await beta.next()).toMatchObject({ agents: [{ name: beta.name }] })

    const silent = await connectClient(path)
    const silentClosed = once(silent.socket, 'close')
    await mail.stop()
    await silentClosed
  })
})

type Credential = { launchId: string; token: string; endpoint: string }
type Client = Awaited<ReturnType<typeof connectClient>> & { name: string; worker: boolean }

/** Sends one status event over the real status socket and returns the server's answer. */
async function report(credential: Credential, event: Record<string, unknown>): Promise<unknown> {
  const socket = createConnection(credential.endpoint)
  await once(socket, 'connect')
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
  socket.end(`${JSON.stringify({ version: 1, ...event })}\n`)
  const line = await lines.next()
  socket.destroy()
  return line.done ? null : JSON.parse(line.value)
}

const names = (answer: Line) =>
  Array.isArray(answer.agents) ? answer.agents.map((agent: { name: string }) => agent.name) : []
/** The next message a client is pushed. */
const mailFrom = async (client: Client) => (await client.next()).message
const working = (id: string) => ({ turn: { id, status: 'working' } })

/** A time of the saved conversations' last activity: 2026-12-01 12:mm UTC. */
const savedAt = (minutes: number) => Date.UTC(2026, 11, 1, 12, minutes)

const FOLDERS = [
  { name: 'alpha', path: '/work/alpha' },
  { name: 'docs', path: '/work/docs' }
]

describe.skipIf(process.platform === 'win32')('agent mail workers', () => {
  const cleanups: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  })

  async function setup(options: { cap?: number } = {}) {
    let now = 1_000_000_000
    let records: WorkerRecord[] = []
    const folders = FOLDERS.map((folder) => ({ ...folder }))
    /** Recent history, newest first. */
    const history: SavedConversation[] = []
    /** Launches whose panes the user pinned. */
    const pinned = new Set<string>()
    const reopening: { listener?: Parameters<WorkerHost['onReopened']>[0] } = {}
    const status = new AgentStatusServer()
    const launches: { request: WorkerLaunch; credential: Credential }[] = []
    // Launches the way the app does: a registered status launch whose credentials the pane inherits.
    const host: WorkerHost = {
      launch: async (request) => {
        const credential = status.registerLaunch({
          terminalId: `worker-${launches.length}`,
          cwd: request.folder.path,
          agent: { provider: request.provider, project: request.folder.name }
        })
        launches.push({ request, credential })
        return credential.launchId
      },
      stopTurn: async () => undefined,
      closePane: async (launchId) => {
        if (pinned.has(launchId)) return false
        status.revokeLaunch(launchId)
        return true
      },
      onReopened: (listener) => {
        reopening.listener = listener
      },
      folders: async () => folders,
      recent: async (sessionId) =>
        history.filter((entry) => sessionId === undefined || entry.sessionId === sessionId),
      cap: () => options.cap ?? 4,
      loadRecords: async () => records,
      saveRecords: async (saved) => {
        records = saved
      }
    }
    const dir = await mkdtemp(join(tmpdir(), 'h360-mail-test-'))
    cleanups.push(
      () => rm(dir, { recursive: true, force: true }),
      () => status.stop()
    )
    await status.start()
    const startMail = async () => {
      const mail = new AgentMailServer(status, { workers: host, now: () => now })
      cleanups.push(() => mail.stop())
      const path = await mail.start(dir)
      if (!path) throw new Error('Expected a Unix socket')
      return { mail, path }
    }
    let { mail, path } = await startMail()

    const sequences = new Map<string, number>()
    /** Reports a session snapshot for a launch, as its agent's status hooks do. */
    const snapshot = async (
      credential: Credential,
      sessionId: string,
      fields: Record<string, unknown> = {}
    ) => {
      const sequence = (sequences.get(credential.launchId) ?? 0) + 1
      sequences.set(credential.launchId, sequence)
      const answer = await report(credential, {
        kind: 'session.snapshot',
        launchId: credential.launchId,
        token: credential.token,
        eventId: `${credential.launchId}-${sequence}`,
        sequence,
        sessionId,
        sessionEpoch: 1,
        provider: 'claude',
        turn: null,
        attention: null,
        activeSubagents: null,
        backgroundScripts: null,
        tool: null,
        ...fields
      })
      expect(answer).toEqual({ ok: true, status: 'accepted' })
    }
    const connect = async (credential: Credential): Promise<Client> => {
      const client = await connectClient(path)
      cleanups.push(async () => client.socket.destroy())
      client.send({ type: 'hello', launchId: credential.launchId, token: credential.token })
      const hello = await client.next()
      if (hello.ok !== true || typeof hello.name !== 'string' || typeof hello.worker !== 'boolean')
        throw new Error(`Hello refused: ${JSON.stringify(hello)}`)
      return { ...client, name: hello.name, worker: hello.worker }
    }
    /** An assistant the user started, whose conversation has reported its session ID. */
    const lead = async (
      project: string,
      sessionId = `${project}-session`,
      provider: 'claude' | 'hatfield' = 'claude'
    ) => {
      const credential = status.registerLaunch({
        terminalId: project,
        cwd: `/work/${project}`,
        agent: { provider, project }
      })
      await snapshot(credential, sessionId, { provider })
      return { ...(await connect(credential)), credential }
    }
    let nextId = 100
    const ask = async (client: Client, body: Record<string, unknown>) => {
      const id = nextId++
      client.send({ ...body, id })
      const answer = await client.next()
      expect(answer).toMatchObject({ type: 'result', id })
      return answer
    }
    /** Starts a worker for a lead and connects its channel. */
    const startWorker = async (by: Client, fields: Record<string, unknown> = {}) => {
      const answer = await ask(by, {
        type: 'start',
        provider: 'claude',
        folder: 'docs',
        prompt: 'Summarise the docs folder.',
        ...fields
      })
      const launched = launches.at(-1)
      if (answer.ok !== true || !launched)
        throw new Error(`Start refused: ${JSON.stringify(answer)}`)
      const client = await connect(launched.credential)
      return { ...client, credential: launched.credential, request: launched.request }
    }
    const restartMail = async () => {
      await mail.stop()
      ;({ mail, path } = await startMail())
    }
    return {
      status,
      launches,
      snapshot,
      connect,
      lead,
      ask,
      startWorker,
      restartMail,
      peer: (launchId: string) => mail.peer(launchId),
      folders,
      history,
      pinned,
      reopened: (...conversation: Parameters<Parameters<WorkerHost['onReopened']>[0]>) =>
        reopening.listener?.(...conversation),
      advance: (ms: number) => {
        now += ms
      },
      roster: () => mail.roster()
    }
  }

  it('shows user-started assistants each other and their own workers, and a worker only its lead and siblings', async () => {
    const { lead, startWorker, ask } = await setup()
    const alpha = await lead('alpha')
    const beta = await lead('beta')
    expect(alpha.worker).toBe(false)
    const one = await startWorker(alpha)
    const two = await startWorker(alpha)
    const other = await startWorker(beta)
    expect([one.worker, two.worker, other.worker]).toEqual([true, true, true])

    const alphaView = await ask(alpha, { type: 'agents' })
    expect(names(alphaView)).toEqual([alpha.name, beta.name, one.name, two.name])
    expect(alphaView.agents).toMatchObject([
      { worker: false, yours: false, you: true },
      { worker: false, yours: false },
      { worker: true, lead: alpha.name, yours: true },
      { worker: true, lead: alpha.name, yours: true }
    ])
    expect(names(await ask(beta, { type: 'agents' }))).toEqual([alpha.name, beta.name, other.name])
    const workerView = await ask(one, { type: 'agents' })
    expect(names(workerView)).toEqual([alpha.name, one.name, two.name])
    expect(workerView.agents).toMatchObject([
      { worker: false },
      { you: true, worker: true, lead: alpha.name, yours: false },
      { worker: true, lead: alpha.name, yours: false }
    ])

    for (const [from, to] of [
      [other, one],
      [one, beta],
      [beta, one]
    ] as const)
      expect(await ask(from, { type: 'send', to: to.name, text: 'hi' })).toMatchObject({
        ok: false,
        error: 'unknown-recipient'
      })
    expect(await ask(alpha, { type: 'send', to: one.name, text: 'hi' })).toMatchObject({
      ok: true,
      delivered: true
    })
    expect(await one.next()).toMatchObject({ message: { from: alpha.name, text: 'hi' } })
  })

  it('refuses a start from a worker, for an unknown provider or folder, over the cap, and while workers are off', async () => {
    const { lead, startWorker, ask } = await setup({ cap: 2 })
    const alpha = await lead('alpha')
    const worker = await startWorker(alpha, { model: 'haiku', reasoning: 'low' })
    expect(worker.request).toMatchObject({
      provider: 'claude',
      folder: { name: 'docs', path: '/work/docs' },
      model: 'haiku',
      reasoning: 'low'
    })
    expect(worker.request.prompt).toMatch(/^You are a worker/)
    expect(worker.request.prompt).toContain('"lead"')
    expect(worker.request.prompt).toContain(`Your lead (${alpha.name} now;`)
    expect(worker.request.prompt).toMatch(/\nSummarise the docs folder\.$/)

    const start = { type: 'start', provider: 'claude', folder: 'docs', prompt: 'More.' }
    expect(await ask(worker, start)).toMatchObject({ ok: false, error: 'not-a-lead' })
    expect(await ask(alpha, { ...start, provider: 'codex' })).toMatchObject({
      ok: false,
      error: 'unknown-provider'
    })
    expect(await ask(alpha, { ...start, folder: '/etc' })).toMatchObject({
      ok: false,
      error: 'unknown-folder'
    })
    // A model or reasoning value that could read as a command-line option is not a request at all.
    for (const option of ['model', 'reasoning'])
      expect(await ask(alpha, { ...start, [option]: '--allow-everything' })).toMatchObject({
        ok: false,
        error: 'invalid'
      })
    await startWorker(alpha)
    expect(await ask(alpha, start)).toMatchObject({ ok: false, error: 'cap-reached' })

    const off = await setup({ cap: 0 })
    const gamma = await off.lead('gamma')
    expect(await off.ask(gamma, start)).toMatchObject({ ok: false, error: 'workers-off' })
  })

  it("tells the lead when a worker's turn completes or fails, with the reply, but not for needs-input or a cancelled turn, and when it closes", async () => {
    const { lead, startWorker, snapshot, status } = await setup()
    const alpha = await lead('alpha')
    const worker = await startWorker(alpha)
    await snapshot(worker.credential, 'worker-session', working('t1'))
    await snapshot(worker.credential, 'worker-session', {
      turn: { id: 't1', status: 'completed', response: 'The docs cover setup.' }
    })
    const done = await alpha.next()
    expect(done).toMatchObject({ type: 'mail', message: { from: MAIL_APP_SENDER, replyTo: null } })
    expect(JSON.stringify(done)).toContain(worker.name)
    expect(JSON.stringify(done)).toContain('The docs cover setup.')
    expect(JSON.stringify(done)).not.toContain('limit')

    await snapshot(worker.credential, 'worker-session', {
      ...working('t2'),
      attention: { id: 'ask', reason: 'permission' }
    })
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't2', status: 'cancelled' } })
    await snapshot(worker.credential, 'worker-session', working('t3'))
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't3', status: 'failed' } })
    const failed = await alpha.next()
    expect(failed).toMatchObject({ message: { from: MAIL_APP_SENDER } })
    expect(JSON.stringify(failed)).toContain(`${worker.name}'s turn failed`)

    await snapshot(worker.credential, 'worker-session', working('t4'))
    await snapshot(worker.credential, 'worker-session', {
      turn: { id: 't4', status: 'completed', response: 'x'.repeat(2000) }
    })
    expect(JSON.stringify(await alpha.next())).toContain('at the 2000-character limit')

    status.revokeLaunch(worker.credential.launchId)
    const closed = await alpha.next()
    expect(closed).toMatchObject({ message: { from: MAIL_APP_SENDER } })
    expect(JSON.stringify(closed)).toContain(`${worker.name} closed`)

    const quick = await startWorker(alpha)
    await snapshot(quick.credential, 'quick-session', {
      turn: { id: 'q1', status: 'completed', response: 'Done at once.' }
    })
    expect(JSON.stringify(await alpha.next())).toContain('Done at once.')
  })

  it('delivers mail between two workers and copies it to their lead, and refuses it while the lead is closed', async () => {
    const { lead, startWorker, ask, status } = await setup()
    const alpha = await lead('alpha')
    const one = await startWorker(alpha)
    const two = await startWorker(alpha)
    const sent = await ask(one, { type: 'send', to: two.name, text: 'Which file is yours?' })
    expect(sent).toMatchObject({ ok: true, delivered: true })
    const original = await two.next()
    expect(original).toMatchObject({
      type: 'mail',
      message: { id: sent.messageId, from: one.name, text: 'Which file is yours?' }
    })
    // Only the lead's copy is marked: `cc` tells its reader the message isn't addressed to it.
    expect(original.message).not.toHaveProperty('cc')
    expect(await alpha.next()).toMatchObject({
      type: 'mail',
      message: {
        id: sent.messageId,
        from: one.name,
        to: two.name,
        cc: alpha.name,
        text: `${COPY_NOTE}\n\nWhich file is yours?`
      }
    })
    expect(await ask(one, { type: 'send', to: 'lead', text: 'Done.' })).toMatchObject({
      ok: true
    })
    const toLead = await alpha.next()
    expect(toLead).toMatchObject({ message: { from: one.name, text: 'Done.' } })
    expect(toLead.message).not.toHaveProperty('cc')

    status.revokeLaunch(alpha.credential.launchId)
    expect(await ask(one, { type: 'send', to: two.name, text: 'Still there?' })).toMatchObject({
      ok: false,
      error: 'lead-closed'
    })
    expect(await ask(one, { type: 'send', to: 'lead', text: 'Hello?' })).toMatchObject({
      ok: false,
      error: 'lead-closed'
    })
  })

  it('gives a lead resumed under the same session its open workers back: lead address, notices and cap', async () => {
    const { lead, startWorker, ask, status, snapshot } = await setup({ cap: 1 })
    const alpha = await lead('alpha')
    const worker = await startWorker(alpha)
    expect(await ask(alpha, { type: 'send', to: 'lead', text: 'hi' })).toMatchObject({
      ok: false,
      error: 'unknown-recipient'
    })
    status.revokeLaunch(alpha.credential.launchId)
    expect(await ask(worker, { type: 'agents' })).toMatchObject({
      agents: [{ name: worker.name, lead: null }]
    })

    // A turn that ends while the lead is closed is reported once its conversation is open again.
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't0', status: 'working' } })
    await snapshot(worker.credential, 'worker-session', {
      turn: { id: 't0', status: 'completed', response: 'Done while you were away.' }
    })

    const resumed = await lead('alpha-again', 'alpha-session')
    expect(JSON.stringify(await resumed.next())).toContain('Done while you were away.')
    expect(await ask(worker, { type: 'agents' })).toMatchObject({
      agents: [{ name: worker.name, lead: resumed.name }, { name: resumed.name }]
    })
    expect(await ask(worker, { type: 'send', to: 'lead', text: 'Back?' })).toMatchObject({
      ok: true,
      delivered: true
    })
    expect(await resumed.next()).toMatchObject({ message: { from: worker.name, text: 'Back?' } })
    expect(
      await ask(resumed, { type: 'start', provider: 'claude', folder: 'docs', prompt: 'More.' })
    ).toMatchObject({ ok: false, error: 'cap-reached' })
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't1', status: 'working' } })
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't1', status: 'failed' } })
    expect(JSON.stringify(await resumed.next())).toContain(`${worker.name}'s turn failed`)
  })

  it('resumes a closed worker under its old name, counted toward the cap, also from records a new server loads', async () => {
    const { lead, startWorker, ask, snapshot, launches, connect, restartMail, status } =
      await setup({ cap: 1 })
    const alpha = await lead('alpha')
    const beta = await lead('beta')
    const worker = await startWorker(alpha, { model: 'haiku', reasoning: 'low' })
    await snapshot(worker.credential, 'worker-session')
    expect(await ask(alpha, { type: 'close', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
    expect(await ask(alpha, { type: 'agents', show: 'closed' })).toMatchObject({
      agents: [],
      closed: [{ name: worker.name, provider: 'claude', folder: 'docs' }]
    })
    expect(await ask(beta, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'unknown-worker'
    })

    const busy = await startWorker(alpha)
    expect(await ask(alpha, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'cap-reached'
    })
    // Closed before reporting a session: nothing to resume, and the lead is told so.
    status.revokeLaunch(busy.credential.launchId)
    expect(JSON.stringify(await alpha.next())).toContain("can't be resumed")
    expect(await ask(alpha, { type: 'resume', name: busy.name })).toMatchObject({
      ok: false,
      error: 'unknown-worker'
    })

    // A worker still open when the app stops is kept too.
    const open = await startWorker(alpha)
    await snapshot(open.credential, 'open-session')
    status.revokeLaunch(alpha.credential.launchId)
    await restartMail()
    status.revokeLaunch(open.credential.launchId)
    const again = await lead('alpha-again', 'alpha-session')
    expect(await ask(again, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: [{ name: open.name }, { name: worker.name }]
    })
    expect(await ask(again, { type: 'resume', name: worker.name, prompt: 'Go on.' })).toMatchObject(
      { ok: true, worker: worker.name }
    )
    const relaunched = launches.at(-1)
    if (!relaunched) throw new Error('Expected a resume launch')
    expect(relaunched.request).toEqual({
      lead: again.credential.launchId,
      provider: 'claude',
      folder: { name: 'docs', path: '/work/docs' },
      resume: 'worker-session',
      // No model or reasoning: the conversation keeps its own, though its lead chose them at the start.
      prompt: resumedWorkerPrompt('Go on.', again.name)
    })
    const back = await connect(relaunched.credential)
    expect(back).toMatchObject({ name: worker.name, worker: true })
    // The resumed conversation first reports its last turn, which the lead already heard about.
    await snapshot(relaunched.credential, 'worker-session', {
      turn: { id: 'old', status: 'completed', response: 'Old reply.' }
    })
    await snapshot(relaunched.credential, 'worker-session', {
      turn: { id: 'new', status: 'working' }
    })
    await snapshot(relaunched.credential, 'worker-session', {
      turn: { id: 'new', status: 'completed', response: 'New reply.' }
    })
    expect(JSON.stringify(await again.next())).toContain('New reply.')
    expect(await ask(again, { type: 'agents', show: 'all' })).toMatchObject({
      agents: [{ project: 'beta' }, { name: again.name }, { name: worker.name, yours: true }],
      closed: [{ name: open.name }]
    })
  })

  it("knows a closed worker's conversation reopened in its folder as that worker before its first hello, as after an app restart", async () => {
    const { lead, startWorker, ask, snapshot, connect, restartMail, status, reopened } =
      await setup()
    const alpha = await lead('alpha')
    const worker = await startWorker(alpha)
    await snapshot(worker.credential, 'worker-session')
    // The new server knows it only as a closed worker.
    await restartMail()
    status.revokeLaunch(worker.credential.launchId)
    const again = await connect(alpha.credential)
    const reopen = (cwd: string) => {
      const credential = status.registerLaunch({
        terminalId: `reopened-${cwd}`,
        cwd,
        agent: { provider: 'claude', project: cwd }
      })
      reopened(credential.launchId, { provider: 'claude', sessionId: 'worker-session', cwd })
      return credential
    }
    // The same conversation ID in another folder is another conversation.
    expect(await connect(reopen('/work/alpha'))).toMatchObject({ worker: false })
    const restored = reopen('/work/docs')
    // No status event yet: the role is known from the reopening alone.
    const restoredClient = await connect(restored)
    expect(restoredClient).toMatchObject({ name: worker.name, worker: true })
    expect(await ask(again, { type: 'agents', show: 'all' })).toMatchObject({
      agents: [
        { name: again.name },
        { worker: false },
        { name: worker.name, worker: true, yours: true, lead: again.name }
      ],
      closed: []
    })
    // It reopens on its last turn, which the lead already heard about.
    await snapshot(restored, 'worker-session', {
      turn: { id: 'old', status: 'completed', response: 'Old reply.' }
    })
    await snapshot(restored, 'worker-session', { turn: { id: 't1', status: 'working' } })
    await snapshot(restored, 'worker-session', {
      turn: { id: 't1', status: 'completed', response: 'Restored and done.' }
    })
    expect(JSON.stringify(await again.next())).toContain('Restored and done.')
    // Reopened outside resume_worker, it never got a worker prompt: the lead's next message comes after a notice.
    expect(await ask(again, { type: 'send', to: worker.name, text: 'Next.' })).toMatchObject({
      ok: true
    })
    expect(await restoredClient.next()).toMatchObject({
      message: { from: MAIL_APP_SENDER, text: workerJoinedNotice(again.name) }
    })
    expect(await restoredClient.next()).toMatchObject({ message: { text: 'Next.' } })
  })

  it("tells a worker's conversation that missed the worker prompt that it is a worker, once, before its lead's next message", async () => {
    const { lead, startWorker, ask, snapshot, connect, launches } = await setup()
    const alpha = await lead('alpha')
    const send = async (from: Client, to: string, text: string) =>
      expect(await ask(from, { type: 'send', to, text })).toMatchObject({ ok: true })

    // Started with the worker prompt: the lead's messages come alone.
    const fresh = await startWorker(alpha)
    await snapshot(fresh.credential, 'fresh-session')
    await send(alpha, fresh.name, 'Second task.')
    expect(await mailFrom(fresh)).toMatchObject({ from: alpha.name, text: 'Second task.' })

    // The user resumed another conversation into its pane: that one never saw the worker prompt.
    await snapshot(fresh.credential, 'other-session', { sessionEpoch: 2 })
    const sibling = await startWorker(alpha)
    await send(sibling, fresh.name, 'From a sibling.')
    expect(await mailFrom(fresh)).toMatchObject({ from: sibling.name, text: 'From a sibling.' })
    expect(await mailFrom(alpha)).toMatchObject({ cc: alpha.name })
    await send(alpha, fresh.name, 'Third task.')
    expect(await mailFrom(fresh)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: workerJoinedNotice(alpha.name)
    })
    expect(await mailFrom(fresh)).toMatchObject({ from: alpha.name, text: 'Third task.' })
    await send(alpha, fresh.name, 'Fourth task.')
    expect(await mailFrom(fresh)).toMatchObject({ from: alpha.name, text: 'Fourth task.' })

    // Resumed without a prompt: told before the lead's first message.
    await snapshot(sibling.credential, 'sibling-session')
    expect(await ask(alpha, { type: 'close', name: sibling.name })).toMatchObject({ ok: true })
    expect(await ask(alpha, { type: 'resume', name: sibling.name })).toMatchObject({ ok: true })
    const relaunched = launches.at(-1)
    if (!relaunched) throw new Error('Expected a resume launch')
    expect(relaunched.request).not.toHaveProperty('prompt')
    const resumed = await connect(relaunched.credential)
    await send(alpha, resumed.name, 'Pick it up again.')
    expect(await mailFrom(resumed)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: workerJoinedNotice(alpha.name)
    })
    expect(await mailFrom(resumed)).toMatchObject({ text: 'Pick it up again.' })
  })

  it('gives each lead with open workers a colour that its workers share', async () => {
    const { lead, startWorker, peer } = await setup()
    const alpha = await lead('alpha')
    const beta = await lead('beta')
    expect(peer(alpha.credential.launchId)).toEqual({
      name: alpha.name,
      worker: false,
      lead: null,
      group: null
    })
    const first = await startWorker(alpha)
    const second = await startWorker(beta)
    expect(peer(alpha.credential.launchId)).toMatchObject({ group: 0 })
    expect(peer(first.credential.launchId)).toEqual({
      name: first.name,
      worker: true,
      lead: alpha.name,
      group: 0
    })
    expect(peer(beta.credential.launchId)).toMatchObject({ group: 1 })
    expect(peer(second.credential.launchId)).toMatchObject({ lead: beta.name, group: 1 })
  })

  it("moves a lead's open and closed workers with its pane when the pane reports another conversation", async () => {
    const { lead, startWorker, ask, snapshot } = await setup()
    const alpha = await lead('alpha')
    const closed = await startWorker(alpha)
    await snapshot(closed.credential, 'closed-session')
    expect(await ask(alpha, { type: 'close', name: closed.name })).toMatchObject({ ok: true })
    const worker = await startWorker(alpha)
    // As after /clear: the same launch, a new session.
    await snapshot(alpha.credential, 'alpha-cleared', { sessionEpoch: 2 })
    expect(await ask(alpha, { type: 'agents', show: 'all' })).toMatchObject({
      agents: [{ name: alpha.name }, { name: worker.name, yours: true, lead: alpha.name }],
      closed: [{ name: closed.name }]
    })
    expect(await ask(worker, { type: 'send', to: 'lead', text: 'Still mine?' })).toMatchObject({
      ok: true,
      delivered: true
    })
  })

  it('refuses to resume a worker whose folder was replaced by another of the same name', async () => {
    const { lead, startWorker, ask, snapshot, folders } = await setup()
    const alpha = await lead('alpha')
    const worker = await startWorker(alpha)
    await snapshot(worker.credential, 'worker-session')
    expect(await ask(alpha, { type: 'close', name: worker.name })).toMatchObject({ ok: true })
    folders.splice(0, folders.length, { name: 'docs', path: '/elsewhere/docs' })
    expect(await ask(alpha, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'unknown-folder'
    })
  })

  it('keeps apart the workers of two Hatfield leads whose session IDs are the same in different folders', async () => {
    const { lead, startWorker, ask } = await setup()
    const alpha = await lead('alpha', '42', 'hatfield')
    const beta = await lead('beta', '42', 'hatfield')
    const worker = await startWorker(alpha)
    expect(await ask(beta, { type: 'agents' })).toMatchObject({
      agents: [{ name: alpha.name }, { name: beta.name }]
    })
    expect(await ask(beta, { type: 'close', name: worker.name })).toMatchObject({
      ok: false,
      error: 'unknown-worker'
    })
    expect(await ask(worker, { type: 'send', to: 'lead', text: 'Whose am I?' })).toMatchObject({
      ok: true,
      delivered: true
    })
    expect(await alpha.next()).toMatchObject({ message: { from: worker.name } })
  })

  it('leaves a worker the user pinned open and counted when its lead closes it', async () => {
    const { lead, startWorker, ask, pinned } = await setup({ cap: 1 })
    const alpha = await lead('alpha')
    const worker = await startWorker(alpha)
    pinned.add(worker.credential.launchId)
    expect(await ask(alpha, { type: 'close', name: worker.name })).toMatchObject({
      ok: false,
      error: 'pinned'
    })
    expect(
      await ask(alpha, { type: 'start', provider: 'claude', folder: 'docs', prompt: 'More.' })
    ).toMatchObject({ ok: false, error: 'cap-reached' })
    pinned.delete(worker.credential.launchId)
    expect(await ask(alpha, { type: 'close', name: worker.name })).toMatchObject({ ok: true })
  })

  it("refuses stop and close of someone else's worker, and stop of a worker that isn't working", async () => {
    const { lead, startWorker, ask, snapshot } = await setup()
    const alpha = await lead('alpha')
    const beta = await lead('beta')
    const worker = await startWorker(alpha)
    for (const type of ['stop', 'close'])
      expect(await ask(beta, { type, name: worker.name })).toMatchObject({
        ok: false,
        error: 'unknown-worker'
      })
    expect(await ask(alpha, { type: 'stop', name: beta.name })).toMatchObject({
      ok: false,
      error: 'not-your-worker'
    })
    expect(await ask(worker, { type: 'close', name: worker.name })).toMatchObject({
      ok: false,
      error: 'not-a-lead'
    })
    await snapshot(worker.credential, 'worker-session')
    expect(await ask(alpha, { type: 'stop', name: worker.name })).toMatchObject({
      ok: false,
      error: 'not-working'
    })
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't1', status: 'working' } })
    expect(await ask(alpha, { type: 'stop', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
    // An interrupted turn is never reported as over: the stopped worker shows idle until its next turn.
    const shows = async (state: string) =>
      expect(await ask(alpha, { type: 'agents' })).toMatchObject({
        agents: [{ name: alpha.name }, { name: beta.name }, { name: worker.name, state }]
      })
    await shows('idle')
    expect(await ask(alpha, { type: 'stop', name: worker.name })).toMatchObject({
      ok: false,
      error: 'not-working'
    })
    await snapshot(worker.credential, 'worker-session', { turn: { id: 't2', status: 'working' } })
    await shows('working')
  })

  it('refuses more than 30 messages from one peer to another within 10 minutes', async () => {
    const { lead, ask, advance } = await setup()
    const alpha = await lead('alpha')
    const beta = await lead('beta')
    const gamma = await lead('gamma')
    for (let sent = 0; sent < 30; sent++) {
      expect(await ask(alpha, { type: 'send', to: beta.name, text: `${sent}` })).toMatchObject({
        ok: true
      })
      advance(10_000)
    }
    expect(await ask(alpha, { type: 'send', to: beta.name, text: 'again' })).toMatchObject({
      ok: false,
      error: 'rate-limited'
    })
    expect(await ask(alpha, { type: 'send', to: gamma.name, text: 'other' })).toMatchObject({
      ok: true
    })
    advance(10 * 60 * 1000 - 300_000)
    expect(await ask(alpha, { type: 'send', to: beta.name, text: 'later' })).toMatchObject({
      ok: true
    })
  })

  it('lists open peers by default, closed workers or both on request, and folders for a lead only', async () => {
    const { lead, startWorker, ask, status, snapshot } = await setup()
    const alpha = await lead('alpha')
    const kept = await startWorker(alpha)
    const closing = await startWorker(alpha)
    await snapshot(closing.credential, 'closing-session')
    status.revokeLaunch(closing.credential.launchId)
    await alpha.next()
    const folders = ['alpha', 'docs']
    const open = await ask(alpha, { type: 'agents' })
    expect(open).toMatchObject({ folders })
    expect(open).not.toHaveProperty('closed')
    expect(open.agents).toMatchObject([{ name: alpha.name }, { name: kept.name }])
    const closedWorker = { name: closing.name, provider: 'claude', folder: 'docs' }
    expect({ ...(await ask(alpha, { type: 'agents', show: 'closed' })), id: 0 }).toEqual({
      type: 'result',
      id: 0,
      ok: true,
      agents: [],
      closed: [closedWorker],
      folders
    })
    expect(await ask(alpha, { type: 'agents', show: 'all' })).toMatchObject({
      agents: [{ name: alpha.name }, { name: kept.name }],
      closed: [closedWorker],
      folders
    })
    const workerView = await ask(kept, { type: 'agents', show: 'all' })
    expect(workerView).toMatchObject({ closed: [] })
    expect(workerView).not.toHaveProperty('folders')
  })

  it('opens a saved conversation of the folder as a worker of the lead, listed by show "recent", and refuses one that is open, unknown, elsewhere or a worker', async () => {
    const { lead, ask, snapshot, connect, launches, history } = await setup({ cap: 2 })
    const alpha = await lead('alpha')
    const beta = await lead('beta')
    const docs = { name: 'docs', path: '/work/docs' }
    history.push(
      {
        provider: 'claude',
        sessionId: 'earlier-work',
        folder: docs,
        title: 'Implement #144',
        lastModified: savedAt(30)
      },
      // Open in alpha's own pane, and outside every folder start_worker accepts.
      {
        provider: 'claude',
        sessionId: 'alpha-session',
        folder: { name: 'alpha', path: '/work/alpha' },
        title: null,
        lastModified: savedAt(20)
      },
      {
        provider: 'claude',
        sessionId: 'outside',
        folder: undefined,
        title: null,
        lastModified: savedAt(15)
      },
      {
        provider: 'hatfield',
        sessionId: '42',
        folder: docs,
        title: null,
        lastModified: savedAt(10)
      }
    )
    const listed = {
      session: 'earlier-work',
      provider: 'claude',
      folder: 'docs',
      title: 'Implement #144',
      lastActivity: '2026-12-01T12:30:00.000Z'
    }
    const hatfield42 = { session: '42', provider: 'hatfield', folder: 'docs' }
    expect({ ...(await ask(alpha, { type: 'agents', show: 'recent' })), id: 0 }).toEqual({
      type: 'result',
      id: 0,
      ok: true,
      agents: [],
      recent: [listed, { ...hatfield42, title: null, lastActivity: '2026-12-01T12:10:00.000Z' }],
      folders: ['alpha', 'docs']
    })

    const start = {
      type: 'start',
      provider: 'claude',
      folder: 'docs',
      prompt: 'Address the review.',
      session: 'earlier-work'
    }
    const refusal = async (client: Client, fields: Record<string, unknown>, error: string) => {
      const before = launches.length
      expect(await ask(client, { ...start, ...fields })).toMatchObject({ ok: false, error })
      expect(launches).toHaveLength(before)
    }
    await refusal(alpha, { session: 'never-saved' }, 'unknown-session')
    await refusal(alpha, { session: '' }, 'invalid')
    await refusal(alpha, { provider: 'hatfield' }, 'session-elsewhere')
    await refusal(alpha, { folder: 'alpha' }, 'session-elsewhere')
    await refusal(alpha, { session: 'outside' }, 'session-elsewhere')
    await refusal(alpha, { folder: 'alpha', session: 'alpha-session' }, 'session-open')

    expect(await ask(alpha, { ...start, model: 'haiku', reasoning: 'low' })).toMatchObject({
      ok: true
    })
    const opened = launches.at(-1)
    if (!opened) throw new Error('Expected a worker launch')
    expect(opened.request).toMatchObject({
      lead: alpha.credential.launchId,
      provider: 'claude',
      folder: docs,
      resume: 'earlier-work',
      model: 'haiku',
      reasoning: 'low'
    })
    // The conversation never saw a worker's first prompt: its turn starts with the notice naming its lead.
    expect(opened.request.prompt).toBe(resumedWorkerPrompt('Address the review.', alpha.name))
    const worker = await connect(opened.credential)
    expect(worker.worker).toBe(true)
    expect((await ask(alpha, { type: 'agents' })).agents).toContainEqual(
      expect.objectContaining({ name: worker.name, worker: true, lead: alpha.name, yours: true })
    )
    // Open now: neither listed nor opened again, by its lead or another.
    expect(await ask(alpha, { type: 'agents', show: 'recent' })).toMatchObject({
      recent: [hatfield42]
    })
    await refusal(alpha, {}, 'session-open')
    await refusal(beta, {}, 'session-other-lead')

    // The conversation first reports its last turn, from before it was a worker.
    await snapshot(opened.credential, 'earlier-work', {
      turn: { id: 'old', status: 'completed', response: 'Old reply.' }
    })
    await snapshot(opened.credential, 'earlier-work', working('new'))
    await snapshot(opened.credential, 'earlier-work', {
      turn: { id: 'new', status: 'completed', response: 'Review addressed.' }
    })
    const notice = JSON.stringify(await alpha.next())
    expect(notice).toContain('Review addressed.')
    expect(notice).not.toContain('Old reply.')

    // Told with its prompt: the lead's messages come alone.
    const send = async (text: string) =>
      expect(await ask(alpha, { type: 'send', to: worker.name, text })).toMatchObject({ ok: true })
    await send('Next.')
    expect(await mailFrom(worker)).toMatchObject({ from: alpha.name, text: 'Next.' })
    // Another conversation takes its pane: that one never saw a worker prompt, so it is told before the lead's next message.
    history.push({
      provider: 'claude',
      sessionId: 'switched',
      folder: docs,
      title: null,
      lastModified: savedAt(40)
    })
    await snapshot(opened.credential, 'switched', { sessionEpoch: 2 })
    await send('Carry on.')
    expect(await mailFrom(worker)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: workerJoinedNotice(alpha.name)
    })
    expect(await mailFrom(worker)).toMatchObject({ from: alpha.name, text: 'Carry on.' })

    // It counts toward the cap like any worker.
    await ask(alpha, { type: 'start', provider: 'claude', folder: 'docs', prompt: 'More.' })
    await refusal(alpha, { provider: 'hatfield', session: '42' }, 'cap-reached')

    // Closed on the conversation it last reported, which its record keeps.
    expect(await ask(alpha, { type: 'close', name: worker.name })).toMatchObject({ ok: true })
    await refusal(alpha, { session: 'switched' }, 'session-closed-worker')
    await refusal(beta, { session: 'switched' }, 'session-other-lead')
    expect(await ask(alpha, { type: 'resume', name: worker.name, prompt: 'Again.' })).toMatchObject(
      { ok: true, worker: worker.name }
    )
    expect(launches.at(-1)?.request).toMatchObject({
      resume: 'switched',
      prompt: resumedWorkerPrompt('Again.', alpha.name)
    })
  })
})
