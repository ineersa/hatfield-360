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
          you: true
        },
        {
          name: beta.name,
          provider: 'claude',
          project: 'beta',
          cwd: '/work/beta',
          title: null,
          state: 'starting',
          receiving: true,
          you: false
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
