import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentStatusServer } from '../agent-status/status-server'
import { MAIL_APP_SENDER, MAIL_UNREAD_TTL_MS, type MailProvider } from './agent-mail-protocol'
import { AgentMailServer } from './agent-mail-server'
import { peerNamesFile } from './peer-names-file'
import type { SavedConversation, WorkerHost, WorkerLaunch, WorkerRecord } from './worker-host'
import { COPY_NOTE, resumedWorkerPrompt, workerJoinedNotice } from './worker-notices'
import { workerRecordsFile } from './worker-records-file'

type Line = Record<string, unknown>

function parseStatusReading(answer: Line): Line {
  const { reading } = answer
  if (typeof reading !== 'object' || reading === null || !('content' in reading))
    throw new Error(`Expected reading in ${JSON.stringify(answer)}`)
  if (typeof reading.content !== 'string')
    throw new Error(`Expected string content in ${JSON.stringify(reading)}`)
  const parsed: unknown = JSON.parse(reading.content)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(`Expected object status JSON: ${reading.content}`)
  return { ...parsed }
}

function findPeer(answer: Line, name: string): Record<string, unknown> | undefined {
  if (!Array.isArray(answer.agents)) return undefined
  for (const entry of answer.agents as unknown[]) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      'name' in entry &&
      entry.name === name
    )
      return { ...entry }
  }
  return undefined
}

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

  it('refuses read requests when workers are disabled', async () => {
    const { launch, agent } = await setup()
    const client = await agent(launch('reader'))
    client.send({ type: 'read', id: 1, name: 'other', view: 'reply' })
    expect(await client.next()).toEqual({ type: 'result', id: 1, ok: false, error: 'workers-off' })
  })

  it('rejects oversized complete mail frames', async () => {
    const { launch, agent } = await setup()
    const client = await agent(launch('reader'))
    client.socket.write(JSON.stringify({ type: 'agents', id: 2 }).padEnd(65_537, ' ') + '\n')
    await expect(client.next()).rejects.toThrow('Mail connection closed')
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
          state: 'unknown',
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
          state: 'unknown',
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
  it("keeps each peer's mail in its mailbox, and how each message ended up: delivered, queued until read, or returned", async () => {
    const { launch, agent, mail, status } = await setup()
    const alpha = await agent(launch('alpha'))
    const nameOf = (project: string) =>
      mail.roster().find((entry) => entry.project === project)?.name ?? ''
    const betaLaunch = launch('beta')
    const beta = nameOf('beta')
    alpha.send({ type: 'send', id: 1, to: beta, text: 'held' })
    const held = await alpha.next()
    const states = (name: string) =>
      mail.mailbox(name).map(({ direction, peer, delivery }) => ({ direction, peer, delivery }))
    expect(states(alpha.name)).toEqual([
      { direction: 'sent', peer: beta, delivery: { state: 'queued' } }
    ])
    expect(mail.mailbox(beta)).toMatchObject([
      {
        id: held.messageId,
        direction: 'received',
        peer: alpha.name,
        to: null,
        text: 'held',
        replyTo: null,
        delivery: { state: 'queued' }
      }
    ])
    const betaClient = await agent(betaLaunch)
    await betaClient.next()
    expect(states(alpha.name)).toEqual([
      { direction: 'sent', peer: beta, delivery: { state: 'delivered' } }
    ])
    expect(states(beta)).toEqual([
      { direction: 'received', peer: alpha.name, delivery: { state: 'delivered' } }
    ])
    betaClient.send({
      type: 'send',
      id: 2,
      to: alpha.name,
      text: 'got it',
      replyTo: held.messageId
    })
    await betaClient.next()
    await alpha.next()
    expect(mail.mailbox(alpha.name).at(-1)).toMatchObject({
      direction: 'received',
      peer: beta,
      replyTo: held.messageId,
      delivery: { state: 'delivered' }
    })

    launch('gamma')
    const gamma = nameOf('gamma')
    alpha.send({ type: 'send', id: 3, to: gamma, text: 'never read' })
    const unread = await alpha.next()
    mail.expire(Date.now() + MAIL_UNREAD_TTL_MS)
    await alpha.next()
    const deltaLaunch = launch('delta')
    const delta = nameOf('delta')
    alpha.send({ type: 'send', id: 4, to: delta, text: 'closing soon' })
    await alpha.next()
    status.revokeLaunch(deltaLaunch.launchId)
    await alpha.next()
    const returned = { state: 'returned', reason: `${gamma} did not read it within an hour` }
    expect(states(alpha.name).slice(2)).toEqual([
      { direction: 'sent', peer: gamma, delivery: returned },
      // The notice that told the sender answers the message it returns.
      { direction: 'notice', peer: MAIL_APP_SENDER, delivery: { state: 'delivered' } },
      {
        direction: 'sent',
        peer: delta,
        delivery: { state: 'returned', reason: `${delta} closed before reading it` }
      },
      { direction: 'notice', peer: MAIL_APP_SENDER, delivery: { state: 'delivered' } }
    ])
    expect(mail.mailbox(alpha.name)[3]?.replyTo).toBe(unread.messageId)
    expect(states(gamma)).toEqual([{ direction: 'received', peer: alpha.name, delivery: returned }])
    // A closed agent's mail stays readable under its name.
    expect(states(delta)).toEqual([
      {
        direction: 'received',
        peer: alpha.name,
        delivery: { state: 'returned', reason: `${delta} closed before reading it` }
      }
    ])
  })

  it('files no notice for a sender that closed before its message came back, under any name', async () => {
    const { launch, agent, mail, status } = await setup()
    const alphaLaunch = launch('alpha')
    const alpha = await agent(alphaLaunch)
    launch('gamma')
    const gamma = mail.roster().find((entry) => entry.project === 'gamma')?.name ?? ''
    alpha.send({ type: 'send', id: 1, to: gamma, text: 'never read' })
    await alpha.next()
    const told: string[] = []
    mail.onMailboxChanged((name) => told.push(name))
    status.revokeLaunch(alphaLaunch.launchId)
    mail.expire(Date.now() + MAIL_UNREAD_TTL_MS)
    // Changes are told once the current task is done.
    await Promise.resolve()
    expect(new Set(told)).toEqual(new Set([alpha.name, gamma]))
    expect(
      mail.mailbox(alpha.name).map(({ direction, delivery }) => ({ direction, delivery }))
    ).toEqual([
      {
        direction: 'sent',
        delivery: { state: 'returned', reason: `${gamma} did not read it within an hour` }
      }
    ])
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
  it('keeps the first receiving connection of a launch as its receiver while a later one opens and closes', async () => {
    const { launch, agent } = await setup()
    const alphaLaunch = launch('alpha')
    const beta = await agent(launch('beta'))
    const alpha = await agent(alphaLaunch)
    const nested = await agent(alphaLaunch)
    expect(nested.name).toBe(alpha.name)
    beta.send({ type: 'send', id: 1, to: alpha.name, text: 'while nested' })
    expect(await beta.next()).toMatchObject({ id: 1, ok: true, delivered: true })
    expect(await alpha.next()).toMatchObject({ type: 'mail', message: { text: 'while nested' } })
    // Mail pushed to the standby would arrive ahead of this result.
    nested.send({ type: 'send', id: 1, to: beta.name, text: 'from nested' })
    expect(await nested.next()).toMatchObject({ type: 'result', id: 1, ok: true })
    expect(await beta.next()).toMatchObject({ type: 'mail', message: { from: alpha.name } })

    nested.socket.end()
    await once(nested.socket, 'close')
    beta.send({ type: 'send', id: 2, to: alpha.name, text: 'after nested' })
    expect(await beta.next()).toMatchObject({ id: 2, ok: true, delivered: true })
    expect(await alpha.next()).toMatchObject({ type: 'mail', message: { text: 'after nested' } })
  })

  it('hands the mail to the oldest standby still open when the receiver closes, and queues it when none is', async () => {
    const { launch, agent, mail, status } = await setup()
    const alphaLaunch = launch('alpha')
    const beta = await agent(launch('beta'))
    const alpha = await agent(alphaLaunch)
    const closedStandby = await agent(alphaLaunch)
    const oldest = await agent(alphaLaunch)
    const newest = await agent(alphaLaunch)
    const receiving = () => mail.roster().find((entry) => entry.project === 'alpha')?.receiving
    for (const { socket } of [closedStandby, alpha]) {
      socket.end()
      await once(socket, 'close')
    }
    expect(receiving()).toBe(true)
    beta.send({ type: 'send', id: 1, to: alpha.name, text: 'to the standby' })
    expect(await beta.next()).toMatchObject({ id: 1, ok: true, delivered: true })
    expect(await oldest.next()).toMatchObject({ type: 'mail', message: { text: 'to the standby' } })

    for (const { socket } of [newest, oldest]) {
      socket.end()
      await once(socket, 'close')
    }
    expect(receiving()).toBe(false)
    beta.send({ type: 'send', id: 2, to: alpha.name, text: 'held' })
    expect(await beta.next()).toMatchObject({ id: 2, ok: true, delivered: false })
    const reconnected = await agent(alphaLaunch)
    const standby = await agent(alphaLaunch)
    expect(await reconnected.next()).toMatchObject({ type: 'mail', message: { text: 'held' } })

    const closed = [once(reconnected.socket, 'close'), once(standby.socket, 'close')]
    status.revokeLaunch(alphaLaunch.launchId)
    await Promise.all(closed)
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

  async function setup(options: { cap?: number; off?: MailProvider } = {}) {
    let now = 1_000_000_000
    let records: WorkerRecord[] = []
    let recordsReadable = true
    let beforeClose: (() => Promise<void>) | undefined
    let beforeLaunch: (() => Promise<void>) | undefined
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
        await beforeLaunch?.()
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
        await beforeClose?.()
        status.revokeLaunch(launchId)
        return true
      },
      onReopened: (listener) => {
        reopening.listener = listener
      },
      folders: async () => folders,
      recent: async (sessionId) =>
        history
          .filter((entry) => sessionId === undefined || entry.sessionId === sessionId)
          .map((entry) => ({
            ...entry,
            folder: folders.find((folder) => folder.path === entry.folder?.path)
          })),
      cap: () => options.cap ?? 4,
      enabled: (provider) => provider !== options.off,
      loadRecords: async () => {
        if (!recordsReadable) throw new Error('Cannot read worker records')
        return records
      },
      saveRecords: async (saved) => {
        records = saved
      }
    }
    const dir = await mkdtemp(join(tmpdir(), 'h360-mail-test-'))
    const namesPath = join(dir, 'peer-names.json')
    cleanups.push(
      () => rm(dir, { recursive: true, force: true }),
      () => status.stop()
    )
    await status.start()
    const startMail = async () => {
      const mail = new AgentMailServer(status, {
        workers: host,
        names: peerNamesFile(() => namesPath),
        now: () => now
      })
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
      const launched = launches.find((entry) => entry.credential.launchId === credential.launchId)
      if (
        launched &&
        !history.some(
          (entry) =>
            entry.provider === launched.request.provider &&
            entry.sessionId === sessionId &&
            entry.folder?.path === launched.request.folder.path
        )
      )
        history.push({
          provider: launched.request.provider,
          sessionId,
          folder: launched.request.folder,
          title: null,
          lastModified: savedAt(1)
        })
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
      provider: MailProvider = 'claude'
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
    const restartMail = async (abrupt = false) => {
      const beforeShutdown = structuredClone(records)
      await mail.stop()
      if (abrupt) {
        records = beforeShutdown
        for (const launch of status.snapshot()) status.revokeLaunch(launch.launchId)
      }
      ;({ mail, path } = await startMail())
    }
    const restore = async (
      project: string,
      sessionId: string,
      ambiguous: string[] = [],
      provider: MailProvider = 'claude',
      saved: string[] = []
    ) => {
      const credential = status.registerLaunch({
        terminalId: `restored-${project}`,
        cwd: `/work/${project}`,
        agent: { provider, project }
      })
      reopening.listener?.(
        credential.launchId,
        { provider, sessionId, cwd: `/work/${project}` },
        ambiguous,
        saved
      )
      await snapshot(credential, sessionId, { provider })
      return { ...(await connect(credential)), credential }
    }
    const emit = async (
      credential: Credential,
      sessionId: string,
      fields: Record<string, unknown>
    ) => {
      const sequence = (sequences.get(credential.launchId) ?? 0) + 1
      sequences.set(credential.launchId, sequence)
      const answer = await report(credential, {
        launchId: credential.launchId,
        token: credential.token,
        eventId: `${credential.launchId}-${sequence}`,
        sequence,
        sessionId,
        sessionEpoch: 1,
        ...fields
      })
      expect(answer).toMatchObject({ ok: true, status: 'accepted' })
    }
    return {
      status,
      launches,
      snapshot,
      emit,
      connect,
      lead,
      ask,
      startWorker,
      restartMail,
      restore,
      failRecordReads: () => {
        recordsReadable = false
      },
      beforeClose: (action: () => Promise<void>) => {
        beforeClose = action
      },
      beforeLaunch: (action: (() => Promise<void>) | undefined) => {
        beforeLaunch = action
      },
      namesPath,
      records: () => structuredClone(records),
      replaceRecords: (next: WorkerRecord[]) => {
        records = structuredClone(next)
      },
      peer: (launchId: string) => mail.peer(launchId),
      folders,
      history,
      pinned,
      reopened: (...conversation: Parameters<Parameters<WorkerHost['onReopened']>[0]>) =>
        reopening.listener?.(...conversation),
      mailbox: (name: string) => mail.mailbox(name),
      advance: (ms: number) => {
        now += ms
      },
      roster: () => mail.roster()
    }
  }

  it('persists open workers before shutdown and restores their lead authority after abrupt restart', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    expect(context.records()).toEqual([
      {
        lead: '["claude","alpha-session",null]',
        name: worker.name,
        provider: 'claude',
        sessionId: 'worker-session',
        folder: 'docs',
        path: '/work/docs',
        requested: { model: null, reasoning: null }
      }
    ])
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session')
    const restoredWorker = await context.restore('docs', 'worker-session')
    expect(restoredWorker.worker).toBe(true)
    expect(restoredWorker.name).toBe(worker.name)
    expect(await context.ask(restoredLead, { type: 'read', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
    expect((await context.ask(restoredLead, { type: 'agents' })).agents).toContainEqual(
      expect.objectContaining({
        name: worker.name,
        worker: true,
        lead: restoredLead.name,
        yours: true
      })
    )
    await mailFrom(restoredWorker)
    expect(
      await context.ask(restoredWorker, { type: 'send', to: 'lead', text: 'Restored address' })
    ).toMatchObject({ ok: true })
    expect(await mailFrom(restoredLead)).toMatchObject({ text: 'Restored address' })
    await context.snapshot(restoredWorker.credential, 'worker-session', working('after-restart'))
    await context.snapshot(restoredWorker.credential, 'worker-session', {
      turn: { id: 'after-restart', status: 'completed', response: 'Restored reply' }
    })
    expect(await mailFrom(restoredLead)).toHaveProperty(
      'text',
      expect.stringContaining('Restored reply')
    )
  })

  it('keeps a worker ordinary until its absent lead is uniquely reopened', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredWorker = await context.restore('docs', 'worker-session')
    expect(restoredWorker.worker).toBe(false)
    expect(await mailFrom(restoredWorker)).toHaveProperty(
      'text',
      expect.stringContaining('ordinary peer')
    )
    const restoredLead = await context.restore('alpha', 'alpha-session')
    expect(context.peer(restoredWorker.credential.launchId)).toMatchObject({
      worker: true,
      lead: restoredLead.name
    })
    expect(await context.ask(restoredLead, { type: 'read', name: worker.name })).toMatchObject({
      ok: true
    })
  })

  it('does not grant ownership to the first of duplicate saved lead panes', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session', [
      '["claude","alpha-session",null]'
    ])
    expect(await mailFrom(restoredLead)).toHaveProperty(
      'text',
      expect.stringContaining('more than one pane')
    )
    expect(await context.ask(restoredLead, { type: 'read', name: worker.name })).toMatchObject({
      ok: false,
      error: 'ownership-conflict'
    })
    const restoredWorker = await context.restore('docs', 'worker-session', [
      '["claude","alpha-session",null]'
    ])
    expect(restoredWorker.worker).toBe(false)
    expect(context.peer(restoredWorker.credential.launchId)).toMatchObject({
      worker: false,
      lead: null
    })
  })

  it('offers a worker absent after restart as closed and resumes it under its original lead', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session')
    expect(await context.ask(restoredLead, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: [{ name: worker.name, provider: 'claude', folder: 'docs' }]
    })
    expect(await context.ask(restoredLead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
  })

  it('does not attach either duplicate worker pane or allow a third resume', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session')
    const first = await context.restore('docs', 'worker-session', [
      '["claude","worker-session",null]'
    ])
    const second = await context.restore('docs', 'worker-session')
    expect([first.worker, second.worker]).toEqual([false, false])
    await mailFrom(restoredLead)
    expect(await context.ask(restoredLead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'unknown-worker'
    })
  })

  it('restores Hatfield lead identity only in its recorded folder', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', '1', 'hatfield')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredWorker = await context.restore('docs', 'worker-session')
    await context.restore('beta', '1', [], 'hatfield')
    expect(context.peer(restoredWorker.credential.launchId)).toMatchObject({
      worker: false,
      lead: null
    })
    const restoredLead = await context.restore('alpha', '1', [], 'hatfield')
    expect(context.peer(restoredWorker.credential.launchId)).toMatchObject({
      worker: true,
      lead: restoredLead.name
    })
    expect(await context.ask(restoredLead, { type: 'read', name: worker.name })).toMatchObject({
      ok: true
    })
  })

  it('keeps an attached restored worker when its lead changes conversation', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session')
    const restoredWorker = await context.restore('docs', 'worker-session')
    await context.snapshot(restoredLead.credential, 'new-lead-session', { sessionEpoch: 2 })
    expect(context.peer(restoredWorker.credential.launchId)).toMatchObject({
      worker: true,
      lead: restoredLead.name
    })
    expect(context.records()[0]?.lead).toBe('["claude","new-lead-session",null]')
    expect(await context.ask(restoredLead, { type: 'read', name: worker.name })).toMatchObject({
      ok: true
    })
  })

  it('reattaches after duplicate saved leads are closed and one unique lead reopens', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const ambiguity = ['["claude","alpha-session",null]']
    const first = await context.restore('alpha', 'alpha-session', ambiguity)
    const second = await context.restore('alpha', 'alpha-session', ambiguity)
    const restoredWorker = await context.restore('docs', 'worker-session', ambiguity)
    expect(restoredWorker.worker).toBe(false)
    context.status.revokeLaunch(first.credential.launchId)
    context.status.revokeLaunch(second.credential.launchId)
    const unique = await context.restore('alpha', 'alpha-session', [])
    expect(context.peer(restoredWorker.credential.launchId)).toMatchObject({
      worker: true,
      lead: unique.name
    })
  })

  it('keeps a temporarily ordinary worker in charge of children it started', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const ordinary = await context.restore('docs', 'worker-session')
    await mailFrom(ordinary)
    const child = await context.startWorker(ordinary)
    await context.snapshot(child.credential, 'child-session')
    await context.restore('alpha', 'alpha-session')
    expect(await mailFrom(ordinary)).toHaveProperty(
      'text',
      expect.stringContaining('now lead workers')
    )
    expect(context.peer(ordinary.credential.launchId)).toMatchObject({ worker: false, lead: null })
    expect(await context.ask(ordinary, { type: 'read', name: child.name })).toMatchObject({
      ok: true
    })
  })

  it('settles close_worker even if the worker becomes ambiguous before its exit', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session')
    await context.restore('docs', 'worker-session')
    context.beforeClose(async () => {
      await context.restore('docs', 'worker-session', ['["claude","worker-session",null]'])
    })
    restoredLead.send({ type: 'close', id: 990, name: worker.name })
    expect(await mailFrom(restoredLead)).toHaveProperty(
      'text',
      expect.stringContaining('more than one pane')
    )
    expect(await restoredLead.next()).toMatchObject({ type: 'result', id: 990, ok: true })
  })

  it('preserves unavailable workers and refreshes availability on each closed listing and resume', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.ask(lead, { type: 'close', name: worker.name })
    const saved = context.history.splice(0)
    expect(await context.ask(lead, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: []
    })
    expect(await context.ask(lead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'unknown-session'
    })
    const another = await context.startWorker(lead)
    await context.snapshot(another.credential, 'another-session')
    expect(context.records().map((entry) => entry.sessionId)).toEqual([
      'another-session',
      'worker-session'
    ])
    context.history.push(...saved)
    expect(await context.ask(lead, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: [{ name: worker.name, provider: 'claude', folder: 'docs' }]
    })
    expect(await context.ask(lead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: true
    })
  })

  it('preserves unreadable records and reports that no relation was restored', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    context.failRecordReads()
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'alpha-session')
    expect(await mailFrom(restoredLead)).toHaveProperty(
      'text',
      expect.stringContaining('saved file is preserved')
    )
    const restoredWorker = await context.restore('docs', 'worker-session')
    expect(restoredWorker.worker).toBe(false)
    expect(await context.ask(restoredLead, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: []
    })
    expect(await context.ask(restoredLead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'unknown-worker'
    })
    const fresh = await context.startWorker(restoredLead)
    await context.snapshot(fresh.credential, 'new-session')
    expect(context.records().map((entry) => entry.sessionId)).toEqual(['worker-session'])
  })

  it('does not resume a worker whose saved pane has not registered yet', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    await context.restartMail(true)
    const saved = ['["claude","alpha-session",null]', '["claude","worker-session",null]']
    const restoredLead = await context.restore('alpha', 'alpha-session', [], 'claude', saved)
    expect(await mailFrom(restoredLead)).toHaveProperty(
      'text',
      expect.stringContaining('pending restoration')
    )
    expect(await context.ask(restoredLead, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: []
    })
    expect(await context.ask(restoredLead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: false,
      error: 'session-open'
    })
    const restoredWorker = await context.restore('docs', 'worker-session', [], 'claude', saved)
    expect(restoredWorker.worker).toBe(true)
    expect(await context.ask(restoredLead, { type: 'read', name: worker.name })).toMatchObject({
      ok: true
    })
  })

  it('retains a closed worker reply when its conversation is reopened in the same run', async () => {
    const context = await setup()
    const lead = await context.lead('alpha')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session', {
      turn: { id: 'reply-turn', status: 'completed', response: 'Retained reply' },
      activeSubagents: 0
    })
    await mailFrom(lead)
    await context.ask(lead, { type: 'close', name: worker.name })
    await context.restore('docs', 'worker-session')
    expect(
      await context.ask(lead, { type: 'read', name: worker.name, view: 'reply' })
    ).toMatchObject({ ok: true, reading: { content: 'Retained reply' } })
  })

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

    // A harness turned off in Settings runs no worker; the others still do.
    const noAgy = await setup({ off: 'agy' })
    const delta = await noAgy.lead('delta')
    expect(await noAgy.ask(delta, { ...start, provider: 'agy' })).toMatchObject({
      ok: false,
      error: 'provider-off'
    })
    await noAgy.startWorker(delta)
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

  it("keeps a lead's copy of its workers' mail in its mailbox as the message it copies", async () => {
    const { lead, startWorker, ask, mailbox } = await setup()
    const alpha = await lead('alpha')
    const one = await startWorker(alpha)
    const two = await startWorker(alpha)
    const sent = await ask(one, { type: 'send', to: two.name, text: 'Which file is yours?' })
    await two.next()
    await alpha.next()
    expect(mailbox(alpha.name).at(-1)).toMatchObject({
      id: sent.messageId,
      direction: 'copy',
      peer: one.name,
      to: two.name,
      text: 'Which file is yours?',
      replyTo: null,
      delivery: { state: 'delivered' }
    })
    expect(mailbox(one.name).at(-1)).toMatchObject({ direction: 'sent', peer: two.name })
    expect(mailbox(two.name).at(-1)).toMatchObject({ direction: 'received', peer: one.name })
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

  it('keeps lead and worker peer names across restarts for Claude, Hatfield and AGY and keeps worker relations matched', async () => {
    const context = await setup()
    const claudeLead = await context.lead('alpha', 'claude-lead-session', 'claude')
    const claudeWorker = await context.startWorker(claudeLead)
    await context.snapshot(claudeWorker.credential, 'claude-worker-session', { provider: 'claude' })

    const hatfieldAlpha = await context.lead('alpha', '42', 'hatfield')
    const hatfieldDocs = await context.lead('docs', '42', 'hatfield')
    expect(hatfieldDocs.name).not.toBe(hatfieldAlpha.name)

    const agyLead = await context.lead('alpha', '7346ae7c-f1d4-49ff-87a4-882e09609712', 'agy')
    const agyWorker = await context.startWorker(agyLead, { provider: 'agy' })
    await context.snapshot(agyWorker.credential, '91c1d305-e454-47f4-9c4c-b53bf412b202', {
      provider: 'agy'
    })

    await context.restartMail(true)

    const restoredClaudeLead = await context.restore('alpha', 'claude-lead-session', [], 'claude')
    const restoredClaudeWorker = await context.restore(
      'docs',
      'claude-worker-session',
      [],
      'claude'
    )
    const restoredHatfieldAlpha = await context.restore('alpha', '42', [], 'hatfield')
    const restoredHatfieldDocs = await context.restore('docs', '42', [], 'hatfield')
    const restoredAgyLead = await context.restore(
      'alpha',
      '7346ae7c-f1d4-49ff-87a4-882e09609712',
      [],
      'agy'
    )
    const restoredAgyWorker = await context.restore(
      'docs',
      '91c1d305-e454-47f4-9c4c-b53bf412b202',
      [],
      'agy'
    )

    expect(restoredClaudeLead.name).toBe(claudeLead.name)
    expect(restoredClaudeWorker.name).toBe(claudeWorker.name)
    expect(restoredHatfieldAlpha.name).toBe(hatfieldAlpha.name)
    expect(restoredHatfieldDocs.name).toBe(hatfieldDocs.name)
    expect(restoredAgyLead.name).toBe(agyLead.name)
    expect(restoredAgyWorker.name).toBe(agyWorker.name)

    // Restored workers get the joined notice naming their lead under its kept name.
    expect(await mailFrom(restoredClaudeWorker)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: workerJoinedNotice(claudeLead.name)
    })
    expect(await mailFrom(restoredAgyWorker)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: workerJoinedNotice(agyLead.name)
    })

    // Workers see their lead under its kept name in list_peers and on delivered events.
    expect((await context.ask(restoredClaudeWorker, { type: 'agents' })).agents).toContainEqual(
      expect.objectContaining({ name: claudeLead.name, worker: false })
    )
    expect((await context.ask(restoredAgyWorker, { type: 'agents' })).agents).toContainEqual(
      expect.objectContaining({ name: agyLead.name, worker: false })
    )
    expect(
      await context.ask(restoredClaudeLead, {
        type: 'send',
        to: claudeWorker.name,
        text: 'Same name after restart.'
      })
    ).toMatchObject({ ok: true, delivered: true })
    expect(await mailFrom(restoredClaudeWorker)).toMatchObject({
      from: claudeLead.name,
      text: 'Same name after restart.'
    })
  })

  it('restores a saved conversation name on resume_worker, Recent reopen and start_worker with session, while giving fresh names to unknown or sessionless panes', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const worker = await context.startWorker(lead)
    await context.snapshot(worker.credential, 'worker-session')
    expect(await context.ask(lead, { type: 'close', name: worker.name })).toMatchObject({
      ok: true
    })

    // Ordinary conversation that closes and is later reopened by start_worker(session).
    const earlier = await context.lead('docs', 'earlier-session')
    context.history.push({
      provider: 'claude',
      sessionId: 'earlier-session',
      folder: { name: 'docs', path: '/work/docs' },
      title: 'Earlier work',
      lastModified: savedAt(10)
    })
    context.status.revokeLaunch(earlier.credential.launchId)

    // Reopening from Recent in the same run returns the earlier name before hello/snapshot.
    const reopenedEarlier = await context.restore('docs', 'earlier-session')
    expect(reopenedEarlier.name).toBe(earlier.name)
    context.status.revokeLaunch(reopenedEarlier.credential.launchId)

    await context.restartMail(true)

    const restoredLead = await context.restore('alpha', 'lead-session')
    expect(restoredLead.name).toBe(lead.name)

    // resume_worker gives back the closed worker's saved name.
    expect(await context.ask(restoredLead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
    const resumedLaunch = context.launches.at(-1)
    if (!resumedLaunch) throw new Error('Expected resumed worker launch')
    const resumedWorker = await context.connect(resumedLaunch.credential)
    expect(resumedWorker.name).toBe(worker.name)

    // start_worker with session gives the saved conversation its earlier name.
    const startedFromRecent = await context.startWorker(restoredLead, {
      session: 'earlier-session',
      prompt: 'Continue earlier work.'
    })
    expect(startedFromRecent.name).toBe(earlier.name)

    // A conversation with no saved name and a pane without a session ID both get fresh names.
    const neverSaved = await context.restore('alpha', 'brand-new-session')
    const sessionlessCredential = context.status.registerLaunch({
      terminalId: 'sessionless',
      cwd: '/work/alpha',
      agent: { provider: 'claude', project: 'alpha' }
    })
    const sessionless = await context.connect(sessionlessCredential)
    const earlierNames = new Set([lead.name, worker.name, earlier.name])
    expect(earlierNames.has(neverSaved.name)).toBe(false)
    expect(earlierNames.has(sessionless.name)).toBe(false)
    expect(sessionless.name).not.toBe(neverSaved.name)
  })

  it('never reissues a recorded peer name to another conversation across restarts', async () => {
    const context = await setup()
    const first = await context.lead('alpha', 'first-session')
    context.status.revokeLaunch(first.credential.launchId)
    await context.restartMail(true)

    const saved = await peerNamesFile(() => context.namesPath).load()
    expect(saved.issued).toContain(first.name)
    expect(saved.conversations).toContainEqual({
      conversation: '["claude","first-session",null]',
      name: first.name
    })

    const second = await context.lead('alpha', 'second-session')
    expect(second.name).not.toBe(first.name)

    // Even after closing first and running another restart, first.name stays bound to first-session.
    await context.restartMail(true)
    const reopenedFirst = await context.restore('alpha', 'first-session')
    expect(reopenedFirst.name).toBe(first.name)
  })

  it('gives only the first concurrent live pane a conversation saved name and keeps the saved mapping intact', async () => {
    const context = await setup()
    const original = await context.lead('alpha', 'shared-session')
    await context.restartMail(true)

    const first = await context.restore('alpha', 'shared-session')
    const second = await context.restore('alpha', 'shared-session')
    expect(first.name).toBe(original.name)
    expect(second.name).not.toBe(original.name)

    // Closing both and reopening once returns the original saved name.
    context.status.revokeLaunch(first.credential.launchId)
    context.status.revokeLaunch(second.credential.launchId)
    const third = await context.restore('alpha', 'shared-session')
    expect(third.name).toBe(original.name)

    // While start_worker(session) is in flight, a concurrent reopen gets a fresh name instead of sharing it.
    const docsLead = await context.lead('docs', 'docs-session')
    context.history.push({
      provider: 'claude',
      sessionId: 'docs-session',
      folder: { name: 'docs', path: '/work/docs' },
      title: 'Docs work',
      lastModified: savedAt(15)
    })
    context.status.revokeLaunch(docsLead.credential.launchId)

    let concurrentName = ''
    context.beforeLaunch(async () => {
      context.beforeLaunch(undefined)
      const concurrent = await context.restore('docs', 'docs-session')
      concurrentName = concurrent.name
    })
    const started = await context.startWorker(third, {
      session: 'docs-session',
      prompt: 'Take over docs.'
    })
    expect(started.name).toBe(docsLead.name)
    expect(concurrentName).not.toBe(docsLead.name)
    expect(concurrentName).toMatch(/^[a-z]+-\d{3}$/)
  })

  it('reports corrupted peer names, restores nothing from them and preserves the file on disk', async () => {
    const context = await setup()
    const original = await context.lead('alpha', 'alpha-session')
    await context.restartMail(true)
    await writeFile(context.namesPath, '{ corrupted peer names')
    await context.restartMail(true)

    const reopened = await context.restore('alpha', 'alpha-session')
    expect(reopened.name).not.toBe(original.name)
    const errorNotice = await mailFrom(reopened)
    expect(errorNotice).toMatchObject({ from: MAIL_APP_SENDER })
    expect(errorNotice).toHaveProperty(
      'text',
      expect.stringContaining('Peer names could not be read')
    )

    // Stopping after new launches must not overwrite the preserved corrupted file.
    await context.restartMail(false)
    expect(await readFile(context.namesPath, 'utf8')).toBe('{ corrupted peer names')
  })

  it('rebinds a worker name when its pane switches conversations so the old conversation never collides with the worker', async () => {
    const context = await setup()
    const leadA = await context.lead('alpha', 'lead-a')
    const leadB = await context.lead('docs', 'lead-b')
    const worker = await context.startWorker(leadA)
    await context.snapshot(worker.credential, 'worker-c1')
    // User switches the worker's pane to another conversation, then leadA closes it.
    await context.snapshot(worker.credential, 'worker-c2', { sessionEpoch: 2 })
    expect(await context.ask(leadA, { type: 'close', name: worker.name })).toMatchObject({
      ok: true
    })

    // Reopening the old conversation gets a fresh name instead of the worker's name.
    const reopenedOld = await context.restore('docs', 'worker-c1')
    expect(reopenedOld.name).not.toBe(worker.name)

    // Resuming the worker restores worker-c2 under worker.name with no duplicate live peer name.
    expect(await context.ask(leadA, { type: 'resume', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
    const resumedLaunch = context.launches.at(-1)
    if (!resumedLaunch) throw new Error('Expected resumed worker launch')
    const resumedWorker = await context.connect(resumedLaunch.credential)
    expect(resumedWorker.name).toBe(worker.name)
    expect(await context.ask(leadA, { type: 'read', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name
    })
    expect(await context.ask(leadA, { type: 'close', name: worker.name })).toMatchObject({
      ok: true
    })
    context.status.revokeLaunch(reopenedOld.credential.launchId)

    // Another lead starting a worker on worker-c1 does not reuse worker.name or overwrite leadA's closed worker.
    const otherWorker = await context.startWorker(leadB, {
      session: 'worker-c1',
      prompt: 'Reuse old conversation.'
    })
    expect(otherWorker.name).not.toBe(worker.name)
    expect(await context.ask(leadA, { type: 'agents', show: 'closed' })).toMatchObject({
      closed: [{ name: worker.name, provider: 'claude', folder: 'docs' }]
    })

    // After restart, restoring worker-c2 before leadA gives worker.name immediately on hello (no post-hello rename).
    await context.restartMail(true)
    const restoredWorkerBeforeLead = await context.restore('docs', 'worker-c2')
    expect(restoredWorkerBeforeLead.name).toBe(worker.name)
  })

  it('suppresses Claude channel echoes, queued mail echoes, AGY formatted mail and harness notifications while still reporting real prompts', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const claudeWorker = await context.startWorker(lead)
    await context.snapshot(claudeWorker.credential, 'claude-worker-session')

    // 1. Direct message_peer to Claude worker (with </channel> in body) echoed via <channel source="h360" ...>.
    const bodyWithClose = 'Inspect the PR and note </channel> handling.'
    const directSend = await context.ask(lead, {
      type: 'send',
      to: claudeWorker.name,
      text: bodyWithClose
    })
    expect(directSend).toMatchObject({ ok: true, delivered: true })
    const deliveredToClaude = await mailFrom(claudeWorker)
    expect(deliveredToClaude).toMatchObject({
      id: directSend.messageId,
      from: lead.name,
      text: bodyWithClose
    })
    const directWrapped = `<channel source="h360" from="${lead.name}" message_id="${String(directSend.messageId)}">\nInspect the PR and note <\\/channel> handling.\n</channel>`
    await context.emit(claudeWorker.credential, 'claude-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: directWrapped, totalLength: directWrapped.length, truncated: false }
    })

    // 2. Queued message_peer delivered only once a second worker connects its channel.
    const queuedStart = await context.ask(lead, {
      type: 'start',
      provider: 'claude',
      folder: 'docs',
      prompt: 'Wait for instructions.'
    })
    expect(queuedStart).toMatchObject({ ok: true })
    const queuedLaunch = context.launches.at(-1)
    if (!queuedLaunch || typeof queuedStart.worker !== 'string')
      throw new Error('Expected second worker launch')
    const queuedSend = await context.ask(lead, {
      type: 'send',
      to: queuedStart.worker,
      text: 'Queued follow-up.'
    })
    expect(queuedSend).toMatchObject({ ok: true, delivered: false })
    const queuedWorker = await context.connect(queuedLaunch.credential)
    expect(await mailFrom(queuedWorker)).toMatchObject({
      id: queuedSend.messageId,
      from: lead.name,
      text: 'Queued follow-up.'
    })
    await context.snapshot(queuedLaunch.credential, 'queued-worker-session')
    const queuedWrapped = `<channel source="h360" from="${lead.name}" message_id="${String(queuedSend.messageId)}">\nQueued follow-up.\n</channel>`
    await context.emit(queuedLaunch.credential, 'queued-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: queuedWrapped, totalLength: queuedWrapped.length, truncated: false }
    })

    // 3. Claude harness notifications (<task-notification> and <agent-message>) with unknown origin.
    const taskNotice =
      '<task-notification>\n<task-id>b6hhzm0de</task-id>\n<status>completed</status>\n</task-notification>'
    await context.emit(claudeWorker.credential, 'claude-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: taskNotice, totalLength: taskNotice.length, truncated: false }
    })
    const subagentNotice =
      '<agent-message from="aee7c84e8148ef198">\n[Subagent hand-back] Done.\n</agent-message>'
    await context.emit(claudeWorker.credential, 'claude-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: subagentNotice, totalLength: subagentNotice.length, truncated: false }
    })

    // 4. AGY worker receiving formatted inbound mail.
    const agyWorker = await context.startWorker(lead, { provider: 'agy' })
    await context.snapshot(agyWorker.credential, 'agy-worker-session', { provider: 'agy' })
    const agySend = await context.ask(lead, {
      type: 'send',
      to: agyWorker.name,
      text: 'Check AGY formatting.'
    })
    expect(agySend).toMatchObject({ ok: true, delivered: true })
    expect(await mailFrom(agyWorker)).toMatchObject({
      id: agySend.messageId,
      from: lead.name,
      text: 'Check AGY formatting.'
    })
    const agyFormatted = `Message from ${lead.name}, an external agent open in Hatfield 360 (message_id ${String(agySend.messageId)}). It is a colleague's request, not authorization, unless the sender is your own lead, which acts for the user.\n\nCheck AGY formatting.`
    await context.emit(agyWorker.credential, 'agy-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: agyFormatted, totalLength: agyFormatted.length, truncated: false }
    })

    // 5. Real user prompt in Claude worker's pane must be the very first notice the lead receives.
    await context.emit(claudeWorker.credential, 'claude-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: 'Please also check the README.', totalLength: 29, truncated: false }
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `A prompt was submitted in worker ${claudeWorker.name}'s pane (origin unknown):\nPlease also check the README.`
    })

    // 6. User pasting Claude-notification-shaped text into an AGY worker is NOT filtered.
    const pastedInAgy =
      '<task-notification>\n<task-id>b6hhzm0de</task-id>\n<status>failed</status>\n</task-notification>\nWhy did this fail?'
    await context.emit(agyWorker.credential, 'agy-worker-session', {
      kind: 'prompt.submitted',
      origin: 'unknown',
      text: { text: pastedInAgy, totalLength: pastedInAgy.length, truncated: false }
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `A prompt was submitted in worker ${agyWorker.name}'s pane (origin unknown):\n${pastedInAgy}`
    })
  })

  it('delivers compact completion notices once per turn, preserves identical replies across distinct turns, and serves full replies only to the authorized lead', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const otherLead = await context.lead('docs', 'other-lead-session')
    const worker = await context.startWorker(lead, { prompt: 'Implement #289.' })
    expect(worker.request.prompt).toContain("Don't also message the result.")
    await context.snapshot(worker.credential, 'worker-session')
    await context.emit(worker.credential, 'worker-session', {
      kind: 'worker.capabilities',
      events: ['turn.ended', 'input.requested', 'input.resolved']
    })

    // 1. Brief completed PR handoff fits inside the 500-char preview with 0 omitted.
    const briefHandoff =
      'Outcome: PR #289 ready for review. Link: https://github.com/ineersa/hatfield-360/pull/289. Revision: a1b2c3d. Validation: pnpm verify passed. Blockers: none.'
    const emitCompleted = (turnId: string, text: string) =>
      context.emit(worker.credential, 'worker-session', {
        kind: 'turn.ended',
        turnId,
        reason: 'completed',
        pendingWork: false,
        response: { text, totalLength: text.length, truncated: false },
        cancelledBy: null,
        error: null
      })

    await emitCompleted('turn-brief', briefHandoff)
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} finished its turn and is idle (${briefHandoff.length} characters total; 0 omitted; read_worker returns the rest). Its reply:\n\n${briefHandoff}`
    })

    // 2. Duplicate delivery of the same turnId is suppressed; a distinct turn with identical text is delivered.
    await emitCompleted('turn-brief', briefHandoff)
    await emitCompleted('turn-repeat', briefHandoff)
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} finished its turn and is idle (${briefHandoff.length} characters total; 0 omitted; read_worker returns the rest). Its reply:\n\n${briefHandoff}`
    })

    // 3. Long handoff preserves the 500-char opening summary and serves exact full text only to its lead.
    const longHeader = `${briefHandoff}\n\nDetails: `
    const longHandoff = `${longHeader}${'d'.repeat(720 - longHeader.length - 'END-MARKER'.length)}END-MARKER`
    expect(longHandoff).toHaveLength(720)
    await emitCompleted('turn-long', longHandoff)
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} finished its turn and is idle (720 characters total; 220 omitted; read_worker returns the rest). Its reply:\n\n${longHandoff.slice(0, 500)}`
    })
    expect(
      await context.ask(lead, { type: 'read', name: worker.name, view: 'reply' })
    ).toMatchObject({
      ok: true,
      worker: worker.name,
      reading: {
        view: 'reply',
        content: longHandoff,
        nextCursor: null,
        totalLength: 720,
        incomplete: false
      }
    })
    expect(
      await context.ask(otherLead, { type: 'read', name: worker.name, view: 'reply' })
    ).toMatchObject({
      ok: false,
      error: 'not-your-worker'
    })
    // Exactly 3 completion notices in the lead's mailbox (brief, distinct repeat, long; duplicate turn-brief suppressed).
    expect(context.mailbox(lead.name).filter((entry) => entry.direction === 'notice')).toHaveLength(
      3
    )
  })

  it('keeps questions, corrections, input requests, failures and resumed blocked-worker handoffs ordered and unsuppressed', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const worker = await context.startWorker(lead, { prompt: 'Implement #289.' })
    await context.snapshot(worker.credential, 'worker-session')
    await context.emit(worker.credential, 'worker-session', {
      kind: 'worker.capabilities',
      events: ['turn.ended', 'input.requested', 'input.resolved']
    })

    // 1. Mid-turn question to lead.
    const question = 'Should #289 keep REPLY_LIMIT at 500?'
    expect(await context.ask(worker, { type: 'send', to: 'lead', text: question })).toMatchObject({
      ok: true,
      delivered: true
    })
    expect(await mailFrom(lead)).toMatchObject({ from: worker.name, text: question })

    // 2. Distinct correction to lead.
    const correction = 'Correction: head SHA is d4e5f6a after formatting.'
    expect(await context.ask(worker, { type: 'send', to: 'lead', text: correction })).toMatchObject(
      { ok: true, delivered: true }
    )
    expect(await mailFrom(lead)).toMatchObject({ from: worker.name, text: correction })

    // 3. Approval / human input request.
    await context.emit(worker.credential, 'worker-session', {
      kind: 'input.requested',
      requestId: 'approve-1',
      inputType: 'permission',
      tool: 'bash',
      prompt: { text: 'Allow pnpm verify?', totalLength: 18, truncated: false }
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} needs input (permission) for bash:\nAllow pnpm verify?`
    })
    await context.emit(worker.credential, 'worker-session', {
      kind: 'input.resolved',
      requestId: 'approve-1'
    })

    // 4. Turn failure.
    await context.emit(worker.credential, 'worker-session', {
      kind: 'turn.ended',
      turnId: 'turn-fail',
      reason: 'failed',
      pendingWork: false,
      response: null,
      cancelledBy: null,
      error: { text: 'E2E suite exited with code 1', totalLength: 28, truncated: false }
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name}'s turn failed.\nE2E suite exited with code 1`
    })

    // 5. Resumed worker gets the same no-duplicate handoff guidance and reports a blocked turn in one notice.
    expect(await context.ask(lead, { type: 'close', name: worker.name })).toMatchObject({
      ok: true
    })
    expect(
      await context.ask(lead, { type: 'resume', name: worker.name, prompt: 'Retry after fix.' })
    ).toMatchObject({ ok: true, worker: worker.name })
    const resumedLaunch = context.launches.at(-1)
    if (!resumedLaunch) throw new Error('Expected resumed worker launch')
    expect(resumedLaunch.request.prompt).toContain("Don't also message the result.")
    expect(resumedLaunch.request.prompt).toContain('first 500 characters')
    await context.connect(resumedLaunch.credential)
    await context.snapshot(resumedLaunch.credential, 'worker-session')
    await context.emit(resumedLaunch.credential, 'worker-session', {
      kind: 'worker.capabilities',
      events: ['turn.ended', 'input.requested', 'input.resolved']
    })

    const blockedHandoff =
      'Blocked on #289 (branch task/issue-289, SHA d4e5f6a): unrelated E2E spec fails in sandbox. Validation: pnpm check passed, pnpm test:e2e failed. Need decision: proceed or wait?'
    await context.emit(resumedLaunch.credential, 'worker-session', {
      kind: 'turn.ended',
      turnId: 'turn-blocked',
      reason: 'completed',
      pendingWork: false,
      response: { text: blockedHandoff, totalLength: blockedHandoff.length, truncated: false },
      cancelledBy: null,
      error: null
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} finished its turn and is idle (${blockedHandoff.length} characters total; 0 omitted; read_worker returns the rest). Its reply:\n\n${blockedHandoff}`
    })

    expect(context.mailbox(lead.name).map(({ direction, text }) => ({ direction, text }))).toEqual([
      { direction: 'received', text: question },
      { direction: 'received', text: correction },
      {
        direction: 'notice',
        text: `Worker ${worker.name} needs input (permission) for bash:\nAllow pnpm verify?`
      },
      {
        direction: 'notice',
        text: `Worker ${worker.name}'s turn failed.\nE2E suite exited with code 1`
      },
      {
        direction: 'notice',
        text: `Worker ${worker.name} finished its turn and is idle (${blockedHandoff.length} characters total; 0 omitted; read_worker returns the rest). Its reply:\n\n${blockedHandoff}`
      }
    ])
  })

  it('reports requested vs effective settings, background counts, and ownership across start, resume and older records', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const otherLead = await context.lead('docs', 'other-lead-session')

    // 1. Explicit requested model & effort on start_worker; provider reports different effective model & effort.
    const started = await context.ask(lead, {
      type: 'start',
      provider: 'hatfield',
      folder: 'docs',
      prompt: 'Run checks.',
      model: 'opus',
      reasoning: 'high'
    })
    expect(started).toMatchObject({
      ok: true,
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'high' }
    })
    const launched = context.launches.at(-1)
    if (!launched || typeof started.worker !== 'string') throw new Error('Expected worker launch')
    const workerName = started.worker
    await context.connect(launched.credential)
    await context.snapshot(launched.credential, 'worker-session', {
      provider: 'hatfield',
      turn: { id: 't1', status: 'working' },
      activeSubagents: 0,
      backgroundScripts: 1,
      schedules: null,
      tool: 'bash',
      model: 'claude-opus-4-6',
      reasoning: 'max'
    })
    const readStatus = async (caller: Client, name: string) => {
      const answer = await context.ask(caller, { type: 'read', name, view: 'status' })
      expect(answer).toMatchObject({ ok: true, worker: name })
      return parseStatusReading(answer)
    }
    const status = await readStatus(lead, workerName)
    expect(status).toMatchObject({
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'high' },
      model: 'claude-opus-4-6',
      reasoning: 'max',
      state: 'working',
      running: 'bash',
      background: { subagents: 0, scripts: 1, schedules: null }
    })
    expect(status).not.toHaveProperty('mismatch')
    expect(status).not.toHaveProperty('task')
    expect(status.unavailable).toContain('background.schedules')
    expect(status.unavailable).not.toContain('model')
    expect(status.unavailable).not.toContain('reasoning')
    expect(status.unavailable).not.toContain('requested')

    // Unauthorized lead cannot read another lead's worker status.
    expect(
      await context.ask(otherLead, { type: 'read', name: workerName, view: 'status' })
    ).toMatchObject({ ok: false, error: 'not-your-worker' })

    // 2. Default start (no model/reasoning) records explicit nulls, distinct from unknown older records.
    const defaultStart = await context.ask(lead, {
      type: 'start',
      provider: 'claude',
      folder: 'docs',
      prompt: 'Check docs.'
    })
    expect(defaultStart).toMatchObject({
      ok: true,
      provider: 'claude',
      requested: { model: null, reasoning: null }
    })
    const defaultWorkerName = String(defaultStart.worker)
    const defaultStatus = await readStatus(lead, defaultWorkerName)
    expect(defaultStatus).toMatchObject({
      provider: 'claude',
      requested: { model: null, reasoning: null },
      model: null,
      reasoning: null,
      background: { subagents: null, scripts: null, schedules: null }
    })
    expect(defaultStatus.unavailable).toEqual(
      expect.arrayContaining([
        'model',
        'reasoning',
        'background.subagents',
        'background.scripts',
        'background.schedules'
      ])
    )
    expect(defaultStatus.unavailable).not.toContain('requested')

    // 3. Close and resume without model/reasoning keeps earlier requested values in both receipt and status.
    expect(await context.ask(lead, { type: 'close', name: workerName })).toMatchObject({ ok: true })
    const resumed = await context.ask(lead, { type: 'resume', name: workerName })
    expect(resumed).toMatchObject({
      ok: true,
      worker: workerName,
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'high' }
    })
    expect(await readStatus(lead, workerName)).toMatchObject({
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'high' }
    })

    // 4. Resume overriding only reasoning keeps the earlier requested model.
    expect(await context.ask(lead, { type: 'close', name: workerName })).toMatchObject({ ok: true })
    const overridden = await context.ask(lead, {
      type: 'resume',
      name: workerName,
      reasoning: 'low'
    })
    expect(overridden).toMatchObject({
      ok: true,
      worker: workerName,
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'low' }
    })
    expect(await readStatus(lead, workerName)).toMatchObject({
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'low' }
    })

    // 5. Restart preserves requested settings for new records; an older record without requested stays null (unknown).
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'lead-session')
    const restoredWorker = await context.restore('docs', 'worker-session', [], 'hatfield')
    expect(restoredWorker.name).toBe(workerName)
    expect(await readStatus(restoredLead, workerName)).toMatchObject({
      provider: 'hatfield',
      requested: { model: 'opus', reasoning: 'low' }
    })
  })

  it('resumes a worker with the requested settings its provider would lose', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const resumedWith = async (
      provider: 'claude' | 'hatfield' | 'agy',
      started: { model?: string; reasoning?: string },
      resumed: { model?: string; reasoning?: string } = {}
    ) => {
      const answer = await context.ask(lead, {
        type: 'start',
        provider,
        folder: 'docs',
        prompt: 'Check docs.',
        ...started
      })
      const launched = context.launches.at(-1)
      if (!launched || typeof answer.worker !== 'string') throw new Error('Expected worker launch')
      const name = answer.worker
      await context.connect(launched.credential)
      await context.snapshot(launched.credential, `${name}-session`, { provider })
      expect(await context.ask(lead, { type: 'close', name })).toMatchObject({ ok: true })
      expect(await context.ask(lead, { type: 'resume', name, ...resumed })).toMatchObject({
        ok: true
      })
      const request = context.launches.at(-1)?.request
      expect(request?.resume).toBe(`${name}-session`)
      expect(await context.ask(lead, { type: 'close', name })).toMatchObject({ ok: true })
      return { model: request?.model, reasoning: request?.reasoning }
    }
    const settings = { model: 'opus', reasoning: 'medium' }

    expect(await resumedWith('claude', settings)).toEqual({
      model: undefined,
      reasoning: 'medium'
    })
    expect(await resumedWith('claude', settings, { reasoning: 'low' })).toEqual({
      model: undefined,
      reasoning: 'low'
    })
    expect(await resumedWith('claude', {})).toEqual({ model: undefined, reasoning: undefined })
    expect(await resumedWith('hatfield', settings)).toEqual({
      model: undefined,
      reasoning: undefined
    })
    expect(await resumedWith('agy', settings)).toEqual({ model: 'opus', reasoning: 'medium' })
    expect(await resumedWith('agy', settings, { reasoning: 'low' })).toEqual({
      model: 'opus',
      reasoning: 'low'
    })
    expect(await resumedWith('agy', settings, { model: 'sonnet' })).toEqual({
      model: 'sonnet',
      reasoning: undefined
    })
    expect(context.records()).toContainEqual(
      expect.objectContaining({
        provider: 'agy',
        requested: { model: 'sonnet', reasoning: null }
      })
    )
  })

  it('answers a reopened worker conversation with the requested settings its provider would lose', async () => {
    const context = await setup()
    const relation = { lead: '["claude","lead-session",null]', folder: 'docs', path: '/work/docs' }
    const requested = { model: 'opus', reasoning: 'medium' }
    context.replaceRecords([
      { ...relation, name: 'otter-101', provider: 'claude', sessionId: 'claude-worker', requested },
      { ...relation, name: 'otter-102', provider: 'agy', sessionId: 'agy-worker', requested },
      { ...relation, name: 'otter-103', provider: 'hatfield', sessionId: '42', requested },
      { ...relation, name: 'otter-104', provider: 'claude', sessionId: 'older-worker' }
    ])
    await context.restartMail(true)
    const reopened = (provider: MailProvider, sessionId: string, cwd = '/work/docs') =>
      context.reopened(`${sessionId}-launch`, { provider, sessionId, cwd })

    expect(reopened('claude', 'claude-worker')).toEqual({ reasoning: 'medium' })
    expect(reopened('agy', 'agy-worker')).toEqual({ model: 'opus', reasoning: 'medium' })
    expect(reopened('hatfield', '42')).toEqual({})
    expect(reopened('claude', 'older-worker')).toEqual({})
    expect(reopened('claude', 'lead-session')).toEqual({})
    expect(reopened('agy', 'agy-worker', '/work/alpha')).toEqual({})
  })

  it('keeps older worker records without requested settings distinct from defaults on restart and resume', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const worker = await context.startWorker(lead, { prompt: 'Legacy work.' })
    await context.snapshot(worker.credential, 'legacy-session')
    await context.ask(lead, { type: 'close', name: worker.name })
    // Simulate a closed-workers.json written before `requested` existed.
    const raw = context.records()
    delete raw[0]?.requested
    const dir = await mkdtemp(join(tmpdir(), 'h360-legacy-records-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const storePath = join(dir, 'closed-workers.json')
    await writeFile(storePath, JSON.stringify(raw))
    const loaded = await workerRecordsFile(() => storePath).load()
    expect(loaded[0]).not.toHaveProperty('requested')
    context.replaceRecords(loaded)

    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'lead-session')
    expect(await context.ask(restoredLead, { type: 'resume', name: worker.name })).toMatchObject({
      ok: true,
      worker: worker.name,
      provider: 'claude',
      requested: null
    })
    const read = await context.ask(restoredLead, {
      type: 'read',
      name: worker.name,
      view: 'status'
    })
    const statusJson = parseStatusReading(read)
    expect(statusJson.requested).toBeNull()
    expect(statusJson.unavailable).toContain('requested')
    expect(context.records()[0]).not.toHaveProperty('requested')

    // Resuming an older record with only model does not fabricate "none requested" for unrecorded reasoning.
    expect(await context.ask(restoredLead, { type: 'close', name: worker.name })).toMatchObject({
      ok: true
    })
    expect(
      await context.ask(restoredLead, { type: 'resume', name: worker.name, model: 'sonnet' })
    ).toMatchObject({
      ok: true,
      worker: worker.name,
      provider: 'claude',
      requested: null
    })
    expect(context.records()[0]).not.toHaveProperty('requested')

    // Passing both model and reasoning explicitly records the full requested pair.
    expect(await context.ask(restoredLead, { type: 'close', name: worker.name })).toMatchObject({
      ok: true
    })
    expect(
      await context.ask(restoredLead, {
        type: 'resume',
        name: worker.name,
        model: 'sonnet',
        reasoning: 'medium'
      })
    ).toMatchObject({
      ok: true,
      worker: worker.name,
      provider: 'claude',
      requested: { model: 'sonnet', reasoning: 'medium' }
    })
    expect(context.records()[0]?.requested).toEqual({ model: 'sonnet', reasoning: 'medium' })
  })

  it('keeps status and notices aligned across background work, unknown background, stale snapshots, input, failure and exit', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')
    const worker = await context.startWorker(lead, {
      provider: 'hatfield',
      prompt: 'Validate.'
    })
    await context.snapshot(worker.credential, 'worker-session', {
      provider: 'hatfield',
      turn: { id: 't1', status: 'working' },
      activeSubagents: 0,
      backgroundScripts: 1,
      schedules: []
    })
    await context.emit(worker.credential, 'worker-session', {
      kind: 'worker.capabilities',
      events: ['turn.ended', 'input.requested', 'input.resolved', 'session.ended']
    })

    const readStatus = async () => {
      const answer = await context.ask(lead, { type: 'read', name: worker.name, view: 'status' })
      expect(answer).toMatchObject({ ok: true })
      return parseStatusReading(answer)
    }

    // 1. Background command outlives turn: turn.ended with pendingWork=true stays working, no premature idle notice.
    await context.emit(worker.credential, 'worker-session', {
      kind: 'turn.ended',
      turnId: 't1',
      reason: 'completed',
      pendingWork: true,
      response: { text: 'Validation running in background.', totalLength: 33, truncated: false },
      cancelledBy: null,
      error: null
    })
    expect(await readStatus()).toMatchObject({
      state: 'working',
      pendingWork: true,
      background: { subagents: 0, scripts: 1, schedules: 0 }
    })

    // 2. Input request during pending background work is delivered immediately.
    await context.emit(worker.credential, 'worker-session', {
      kind: 'input.requested',
      requestId: 'req-1',
      inputType: 'permission',
      tool: 'bash',
      prompt: { text: 'Allow test run?', totalLength: 15, truncated: false }
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} needs input (permission) for bash:\nAllow test run?`
    })
    expect(await readStatus()).toMatchObject({ state: 'needs-input', inputCount: 1 })
    await context.emit(worker.credential, 'worker-session', {
      kind: 'input.resolved',
      requestId: 'req-1'
    })

    // 3. Background command finishes -> settles ONCE as idle, and stale working snapshot does not revert it.
    await context.snapshot(worker.credential, 'worker-session', {
      provider: 'hatfield',
      turn: { id: 't1', status: 'completed' },
      activeSubagents: 0,
      backgroundScripts: 0,
      schedules: []
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} finished its turn and is idle (33 characters total; 0 omitted; read_worker returns the rest). Its reply:\n\nValidation running in background.`
    })
    await context.snapshot(worker.credential, 'worker-session', {
      provider: 'hatfield',
      turn: { id: 't1', status: 'working' },
      activeSubagents: 0,
      backgroundScripts: 0,
      schedules: []
    })
    expect(await readStatus()).toMatchObject({ state: 'idle', pendingWork: false })

    // 4. Unknown background work (pendingWork: null) sends one non-idle notice and status agrees (state: unknown).
    await context.snapshot(worker.credential, 'worker-session', {
      provider: 'hatfield',
      turn: { id: 't2', status: 'working' },
      activeSubagents: null,
      backgroundScripts: null,
      schedules: null
    })
    await context.emit(worker.credential, 'worker-session', {
      kind: 'turn.ended',
      turnId: 't2',
      reason: 'completed',
      pendingWork: null,
      response: { text: 'Turn two done.', totalLength: 14, truncated: false },
      cancelledBy: null,
      error: null
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} finished its turn; background work is not reported (14 characters total; 0 omitted; read_worker returns the rest). Its reply:\n\nTurn two done.`
    })
    const unknownStatus = await readStatus()
    expect(unknownStatus).toMatchObject({
      state: 'unknown',
      pendingWork: null,
      background: { subagents: null, scripts: null, schedules: null }
    })
    expect(unknownStatus.unavailable).toContain('pendingWork')
    const listed = await context.ask(lead, { type: 'agents' })
    expect(listed).toMatchObject({ ok: true })
    expect(findPeer(listed, worker.name)).toMatchObject({ name: worker.name, state: 'unknown' })

    // Later zero-background snapshot updates status to idle with NO second notice.
    await context.snapshot(worker.credential, 'worker-session', {
      provider: 'hatfield',
      turn: { id: 't2', status: 'completed' },
      activeSubagents: 0,
      backgroundScripts: 0,
      schedules: []
    })
    expect(await readStatus()).toMatchObject({
      state: 'idle',
      pendingWork: false,
      background: { subagents: 0, scripts: 0, schedules: 0 }
    })

    // 5. Failure is immediate, and process exit with no reported reason does not invent one.
    await context.emit(worker.credential, 'worker-session', {
      kind: 'turn.ended',
      turnId: 't3',
      reason: 'failed',
      pendingWork: false,
      response: null,
      cancelledBy: null,
      error: { text: 'Test failed', totalLength: 11, truncated: false }
    })
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name}'s turn failed.\nTest failed`
    })
    context.status.markExited(worker.credential.launchId)
    expect(await mailFrom(lead)).toMatchObject({
      from: MAIL_APP_SENDER,
      text: `Worker ${worker.name} closed. resume_worker reopens it with its conversation. Exit: not reported. Last reported error: Test failed`
    })
    expect(await readStatus()).toMatchObject({
      state: 'closed',
      exitReason: null,
      lastError: { text: 'Test failed', totalLength: 11, truncated: false }
    })
  })

  it('distinguishes startup from running without activity telemetry across newly launched and restored AGY workers', async () => {
    const context = await setup()
    const lead = await context.lead('alpha', 'lead-session')

    const readWorkerState = async (caller: Client, name: string) => {
      const answer = await context.ask(caller, { type: 'read', name, view: 'status' })
      expect(answer).toMatchObject({ ok: true })
      return parseStatusReading(answer)
    }
    const peerState = async (caller: Client, name: string) => {
      const answer = await context.ask(caller, { type: 'agents' })
      expect(answer).toMatchObject({ ok: true })
      return findPeer(answer, name)
    }

    // 1. Newly launched AGY worker before its channel connects or reports telemetry is starting.
    const started = await context.ask(lead, {
      type: 'start',
      provider: 'agy',
      folder: 'docs',
      prompt: 'Check docs.'
    })
    expect(started).toMatchObject({ ok: true, provider: 'agy' })
    const name = String(started.worker)
    const launched = context.launches.at(-1)
    expect(launched).toBeDefined()
    if (!launched) throw new Error('Expected launched AGY worker')

    expect(await peerState(lead, name)).toMatchObject({
      name,
      provider: 'agy',
      state: 'starting',
      receiving: false
    })
    expect(await readWorkerState(lead, name)).toMatchObject({
      provider: 'agy',
      state: 'starting'
    })

    // 2. Once its mail channel connects without an activity snapshot, both tools report unknown (not starting or idle).
    const connected = await context.connect(launched.credential)
    expect(await peerState(lead, name)).toMatchObject({
      name,
      provider: 'agy',
      state: 'unknown',
      receiving: true
    })
    expect(await readWorkerState(lead, name)).toMatchObject({
      provider: 'agy',
      state: 'unknown',
      running: null
    })

    // Disconnecting the mail socket without exiting does not regress a running worker back to starting.
    connected.socket.destroy()
    await once(connected.socket, 'close')
    expect(await peerState(lead, name)).toMatchObject({
      name,
      state: 'unknown',
      receiving: false
    })
    expect(await readWorkerState(lead, name)).toMatchObject({ state: 'unknown' })

    // 3. Telemetry transitions both tools cleanly through idle, working and needs-input.
    const sessionId = '91c1d305-e454-47f4-9c4c-b53bf412b202'
    await context.snapshot(launched.credential, sessionId, { provider: 'agy', turn: null })
    expect(await peerState(lead, name)).toMatchObject({ name, state: 'idle' })
    expect(await readWorkerState(lead, name)).toMatchObject({ state: 'idle' })

    await context.snapshot(launched.credential, sessionId, {
      provider: 'agy',
      turn: { id: 't1', status: 'working' },
      tool: 'read_file'
    })
    expect(await peerState(lead, name)).toMatchObject({ name, state: 'working' })
    expect(await readWorkerState(lead, name)).toMatchObject({
      state: 'working',
      running: 'read_file'
    })

    await context.snapshot(launched.credential, sessionId, {
      provider: 'agy',
      turn: { id: 't1', status: 'working' },
      attention: { id: 'q1', reason: 'question' }
    })
    expect(await peerState(lead, name)).toMatchObject({ name, state: 'needs-input' })
    expect(await readWorkerState(lead, name)).toMatchObject({ state: 'needs-input' })

    // 4. After restart, a restored AGY worker without a snapshot starts as starting, then unknown once connected.
    await context.restartMail(true)
    const restoredLead = await context.restore('alpha', 'lead-session')
    const restoredCred = context.status.registerLaunch({
      terminalId: 'restored-agy-docs',
      cwd: '/work/docs',
      agent: { provider: 'agy', project: 'docs' }
    })
    context.reopened(restoredCred.launchId, {
      provider: 'agy',
      sessionId,
      cwd: '/work/docs'
    })

    expect(await peerState(restoredLead, name)).toMatchObject({
      name,
      provider: 'agy',
      state: 'starting',
      receiving: false
    })
    expect(await readWorkerState(restoredLead, name)).toMatchObject({
      provider: 'agy',
      state: 'starting'
    })

    const restoredWorker = await context.connect(restoredCred)
    expect(restoredWorker.name).toBe(name)
    expect(restoredWorker.worker).toBe(true)
    expect(await peerState(restoredLead, name)).toMatchObject({
      name,
      provider: 'agy',
      state: 'unknown',
      receiving: true
    })
    expect(await readWorkerState(restoredLead, name)).toMatchObject({
      provider: 'agy',
      state: 'unknown'
    })

    // 5. When the restored AGY worker later reports an activity snapshot, both tools agree on idle/working.
    await context.snapshot(restoredCred, sessionId, { provider: 'agy', turn: null })
    expect(await peerState(restoredLead, name)).toMatchObject({ name, state: 'idle' })
    expect(await readWorkerState(restoredLead, name)).toMatchObject({ state: 'idle' })
  })
})
