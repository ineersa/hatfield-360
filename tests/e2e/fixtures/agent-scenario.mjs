import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

let {
  H360_STATUS_ENDPOINT: path,
  H360_STATUS_TOKEN: token,
  H360_STATUS_LAUNCH_ID: launchId
} = process.env
const [provider = 'hatfield', initialSessionId = 'demo', marker = 'demo'] = process.argv.slice(2)
let sessionId = initialSessionId
let sequence = 0
let sessionEpoch = 1
let last
let initial
const snapshot = {
  provider,
  turn: null,
  attention: null,
  activeSubagents: 0,
  backgroundScripts: provider === 'hatfield' ? 0 : null,
  tool: null
}
// A settled turn keeps its ID and trigger; only a completed one carries the final response.
const settle = (status) => {
  const { id, trigger } = snapshot.turn ?? { id: `turn-${sequence + 1}` }
  snapshot.turn = {
    id,
    status,
    ...(trigger ? { trigger } : {}),
    ...(status === 'completed'
      ? { response: 'Reviewed **<3> files**.\n\n- All checks pass\n- Run `pnpm verify`' }
      : {})
  }
}
const print = (message) => process.stdout.write(`${message}\n`)
const send = (event) =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ path }, () => socket.write(`${JSON.stringify(event)}\n`))
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('error', reject)
    socket.on('end', () => reject(new Error('Incomplete status reply')))
    socket.on('data', (chunk) => {
      buffer += chunk
      if (!buffer.includes('\n')) return
      socket.destroy()
      try {
        const reply = JSON.parse(buffer.split('\n')[0])
        if (reply.ok) resolve(reply)
        else reject(new Error(`Status rejected: ${reply.error}`))
      } catch (error) {
        reject(error)
      }
    })
  })
const bootstrapToken = process.env.H360_STATUS_BOOTSTRAP_TOKEN
if (token === undefined && launchId === undefined && path && bootstrapToken) {
  const [processStat, namespace] = await Promise.all([
    readFile('/proc/self/stat', 'utf8'),
    stat('/proc/self/ns/pid', { bigint: true })
  ])
  const reply = await send({
    version: 1,
    kind: 'launch.register',
    bootstrapToken,
    instanceId: randomUUID(),
    provider,
    owner: {
      pid: process.pid,
      pidNamespace: namespace.ino.toString(),
      startTicks: processStat.slice(processStat.lastIndexOf(') ') + 2).split(' ')[19]
    }
  })
  ;({ token, launchId } = reply)
}
if (!path || !token || !launchId) {
  console.error('This demo requires Hatfield 360 reporting credentials.')
  process.exit(1)
}
const sendEvent = async (event) => (await send(event)).status
async function emit(kind, fields = {}) {
  sequence++
  last = {
    version: 1,
    token,
    launchId,
    sessionId,
    sessionEpoch,
    eventId: `event-${sequence}`,
    sequence,
    kind,
    ...fields
  }
  return sendEvent(last)
}

const report = () => emit('session.snapshot', snapshot)

print(`Scenario ready: ${marker}`)
print(`Directory: ${process.cwd()}`)
if (marker === 'prod-loops') {
  print(`Arguments: ${JSON.stringify(process.argv.slice(4))}`)
  print(`Mail: ${process.env.H360_MAIL_ENDPOINT ? 'enabled' : 'disabled'}`)
}
// Resume scenarios acknowledge the real launch credentials without displaying them.
if (marker === 'resume-proof') {
  const requested = process.argv.slice(5)
  if (requested.length !== 1 || requested[0] !== '--resume=7')
    throw new Error('Expected one literal Hatfield resume argument')
  // Hatfield gets agent mail through its extension, so only the endpoint, never Claude's channel arguments.
  if (!process.env.H360_MAIL_ENDPOINT) throw new Error('Expected H360_MAIL_ENDPOINT')
  const fingerprint = createHash('sha256').update(token).digest('hex').slice(0, 16)
  snapshot.title = `Resume proof ${fingerprint}`
  snapshot.attention = { id: 'resume-input', reason: 'external-input' }
  await report()
}
// Restored sessions report under the conversation each resumes.
if (marker === 'restore-order') {
  sessionId = process.argv[5]?.replace(/^--resume=/, '') ?? sessionId
  print(`Conversation ${sessionId}${process.argv[5] ? ' resumed' : ' started'}`)
  await report()
}
if (marker === 'catalog-resume') {
  const [flag, requested, ...extra] = process.argv.slice(5)
  if (flag !== '--resume' || !/^[a-f0-9-]{36}$/.test(requested ?? ''))
    throw new Error('Expected --resume followed by one Claude session ID')
  // Claude launches end with the app's h360 messaging channel.
  const [mcpFlag, mcpConfig = '{}', channelFlag, channel, ...rest] = extra
  const server = JSON.parse(mcpConfig).mcpServers?.h360
  if (
    mcpFlag !== '--mcp-config' ||
    !server?.args?.[0]?.endsWith('agent-channel.js') ||
    channelFlag !== '--dangerously-load-development-channels' ||
    channel !== 'server:h360' ||
    rest.length ||
    !process.env.H360_MAIL_ENDPOINT
  )
    throw new Error('Expected only the h360 channel arguments after the session ID')
  sessionId = requested === initialSessionId ? 'ffffffff-ffff-4fff-8fff-ffffffffffff' : requested
  snapshot.title = `Catalog resume ${requested.slice(-3)}`
  await report()
}
// AGY resumes with one joined option and, like Hatfield, gets only the mail endpoint.
if (marker === 'agy') {
  const requested = process.argv.slice(5)
  if (requested.length) {
    const id = /^--conversation=([a-f0-9-]{36})$/.exec(requested[0] ?? '')?.[1]
    if (requested.length !== 1 || !id || !process.env.H360_MAIL_ENDPOINT)
      throw new Error('Expected one --conversation=<id> argument and H360_MAIL_ENDPOINT')
    sessionId = id
    snapshot.title = `AGY resume ${id.slice(-3)}`
    await report()
  }
}
const input = createInterface({ input: process.stdin, terminal: false })
for await (const command of input) {
  try {
    let reply
    switch (command) {
      case 'start':
      case 'again':
        snapshot.turn = { id: `turn-${sequence + 1}`, status: 'working' }
        snapshot.attention = null
        snapshot.tool = null
        reply = await report()
        if (command === 'start') initial = last
        break
      case 'switch-to-8':
        sessionId = '8'
        sessionEpoch++
        reply = await report()
        break
      case 'reselect':
        sessionEpoch = sequence + 1
        reply = await report()
        break
      case 'title':
        snapshot.title = provider === 'hatfield' ? 'Review <draft>' : 'Triage <draft>'
        reply = await report()
        break
      case 'end-reporting':
        reply = await emit('session.ended')
        break
      case 'tool':
        snapshot.tool = 'Read'
        reply = await report()
        break
      case 'wait':
        snapshot.attention = { id: `input-${sequence + 1}`, reason: 'permission' }
        reply = await report()
        break
      case 'resolve':
        snapshot.attention = null
        reply = await report()
        break
      case 'script':
      case 'script-done':
        snapshot.backgroundScripts = command === 'script' ? 1 : 0
        reply = await report()
        break
      case 'report-failure-on-hangup':
        process.once('SIGHUP', () => {
          settle('failed')
          void report()
            .then((status) => writeFile(join(process.cwd(), 'hangup-report'), status))
            .then(
              () => process.exit(0),
              (error) => {
                console.error(error)
                process.exit(1)
              }
            )
        })
        reply = 'armed'
        break
      case 'child-working':
      case 'child':
        snapshot.activeSubagents = 1
        if (command === 'child')
          snapshot.attention = { id: `input-${sequence + 1}`, reason: 'question' }
        reply = await report()
        break
      case 'children-unknown':
      case 'child-done':
        snapshot.activeSubagents = command === 'child-done' ? 0 : null
        if (snapshot.attention?.reason === 'question') snapshot.attention = null
        reply = await report()
        break
      case 'completed':
      case 'failed':
      case 'cancelled':
        settle(command)
        snapshot.tool = null
        reply = await report()
        // Like the real adapters, only the update that completes the turn carries its response.
        snapshot.turn = Object.fromEntries(
          Object.entries(snapshot.turn).filter(([key]) => key !== 'response')
        )
        break
      case 'schedule':
        snapshot.schedules = [
          { id: 'loop', label: 'Every 5 minutes', recurring: true, nextRunAt: Date.now() + 300_000 }
        ]
        reply = await report()
        break
      case 'schedule-another':
        snapshot.schedules = [
          ...(snapshot.schedules ?? []),
          { id: 'nightly', label: '0 2 * * *', recurring: true, nextRunAt: null }
        ]
        reply = await report()
        break
      case 'unschedule':
        snapshot.schedules = []
        reply = await report()
        break
      case 'scheduled-run':
        snapshot.turn = { id: `turn-${sequence + 1}`, status: 'working', trigger: 'schedule' }
        snapshot.attention = null
        reply = await report()
        break
      case 'message':
        reply = await emit('notification', {
          title: 'Review available',
          body: 'The report is ready.'
        })
        break
      case 'duplicate':
        reply = await sendEvent(last)
        break
      case 'stale':
        reply = await sendEvent({ ...initial, eventId: 'delayed-start' })
        break
      case 'quit':
        input.close()
        break
      default:
        print(
          'Commands: start, again, schedule, schedule-another, unschedule, scheduled-run, tool, wait, resolve, child, child-working, children-unknown, child-done, completed, failed, cancelled, message, duplicate, stale, report-failure-on-hangup, quit'
        )
    }
    if (reply) print(`ACK ${command}: ${reply}`)
  } catch {
    print(`Scenario command failed: ${command}`)
  }
  if (command === 'quit') break
}
process.stdin.pause()
