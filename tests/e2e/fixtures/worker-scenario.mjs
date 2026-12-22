// A stand-in for an agent CLI that leads workers: launched plainly it is a lead, which asks the app's
// mail socket to start, close and resume a worker; launched with worker options it checks them.
import { basename, join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

const {
  H360_STATUS_ENDPOINT: statusPath,
  H360_STATUS_TOKEN: token,
  H360_STATUS_LAUNCH_ID: launchId,
  H360_MAIL_ENDPOINT: mailPath
} = process.env
if (!statusPath || !token || !launchId || !mailPath)
  throw new Error('Expected the status and mail credentials')
const LEAD_SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const WORKER_SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const TASK = 'Count the files.'
const print = (message) => process.stdout.write(`${message}\n`)

const channelAt = process.argv.indexOf('--mcp-config')
if (channelAt === -1 || process.argv[channelAt + 2] !== '--dangerously-load-development-channels')
  throw new Error('Expected the h360 channel arguments')
// A prompt comes last, after `--`, so no option before it can take it as a value.
const last = process.argv.slice(channelAt + 4)
if (last.length && (last.length !== 2 || last[0] !== '--'))
  throw new Error('Expected only a double dash and the prompt after the channel arguments')
const [kept, ...options] = [...process.argv.slice(2, channelAt), ...last.slice(1)]
if (kept !== 'kept') throw new Error("Expected the profile's own argument first")

let sequence = 0
const report = (sessionId, turn) =>
  new Promise((resolve, reject) => {
    sequence++
    const socket = createConnection({ path: statusPath }, () =>
      socket.write(
        `${JSON.stringify({
          version: 1,
          token,
          launchId,
          sessionId,
          sessionEpoch: 1,
          eventId: `event-${sequence}`,
          sequence,
          kind: 'session.snapshot',
          provider: 'claude',
          turn,
          attention: null,
          activeSubagents: 0,
          backgroundScripts: null,
          tool: null
        })}\n`
      )
    )
    socket.setEncoding('utf8')
    socket.on('error', reject)
    socket.on('data', () => {
      socket.destroy()
      resolve()
    })
  })

// The app restores the lead's pane after a restart by resuming its conversation.
const lead = !options.length || (options.length === 2 && options[1] === LEAD_SESSION)
if (process.env.H360_WORKER_TEST_CATALOG) {
  const sessionId = lead ? LEAD_SESSION : WORKER_SESSION
  const directory = join(
    process.env.H360_WORKER_TEST_CATALOG,
    'projects',
    process.cwd().replace(/[^a-zA-Z0-9]/g, '-')
  )
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, `${sessionId}.jsonl`),
    `${JSON.stringify({
      type: 'user',
      isSidechain: false,
      sessionId,
      cwd: process.cwd(),
      timestamp: new Date().toISOString(),
      uuid: sessionId,
      message: { role: 'user', content: TASK }
    })}\n`
  )
}
if (options[0] === '--resume' && options[1] === WORKER_SESSION && !last.length) {
  print(`Restored with: ${options.slice(2).join(' ')}.`)
  // The first hello may precede the lead's restore; the roster later reports the settled relation.
  const mail = createConnection({ path: mailPath }, () =>
    mail.write(`${JSON.stringify({ type: 'hello', launchId, token })}\n`)
  )
  mail.setEncoding('utf8')
  const hello = await new Promise((resolve) => mail.once('data', resolve))
  print(`Restored worker: ${JSON.parse(hello.split('\n')[0]).worker}`)
  await report(WORKER_SESSION, null)
  for await (const line of createInterface({ input: process.stdin, terminal: false })) void line
} else if (!lead) {
  const resumed = options[0] === '--resume'
  const expected = resumed
    ? // Claude's conversation keeps its model but not its effort, so a resume repeats the requested one.
      ['--resume', WORKER_SESSION, '--effort', 'low']
    : ['--model', 'haiku', '--effort', 'low']
  const prompt = options[expected.length]
  // A resumed conversation may never have seen the first prompt, so its new turn says again that it is a worker.
  const [opening, task] = resumed
    ? ['This conversation is now a worker', 'Go on.']
    : ['You are a worker', TASK]
  if (
    expected.some((value, index) => options[index] !== value) ||
    options.length !== expected.length + 1 ||
    last.length !== 2 ||
    !(prompt?.startsWith(opening) && prompt.endsWith(`\n${task}`))
  )
    throw new Error(`Unexpected worker options: ${JSON.stringify(options)}`)
  print(resumed ? 'Worker resumed its conversation' : 'Worker started with its options')
  print(`Folder: ${basename(process.cwd())}`)
  if (resumed) await report(WORKER_SESSION, { id: 'turn-2', status: 'working' })
  await report(WORKER_SESSION, {
    id: resumed ? 'turn-2' : 'turn-1',
    status: 'completed',
    response: resumed ? 'Went on' : `Counted in ${basename(process.cwd())}`
  })
  for await (const line of createInterface({ input: process.stdin, terminal: false })) void line
} else {
  await report(LEAD_SESSION, null)
  const mail = createConnection({ path: mailPath })
  mail.setEncoding('utf8')
  const waiting = new Map()
  let worker
  let buffer = ''
  mail.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const reply = JSON.parse(line)
      if (reply.type === 'hello') print(reply.ok && !reply.worker ? 'Lead ready' : 'Lead refused')
      else if (reply.type === 'mail') {
        const { from, text } = reply.message
        if (from === 'hatfield-360' && text.includes('finished its turn'))
          print(`Reply: ${text.split(/Its reply:\s*/)[1]}`)
      } else waiting.get(reply.id)?.(reply)
    }
  })
  mail.write(`${JSON.stringify({ type: 'hello', launchId, token })}\n`)
  let nextId = 1
  const ask = (request) =>
    new Promise((resolve) => {
      const id = nextId++
      waiting.set(id, resolve)
      mail.write(`${JSON.stringify({ ...request, id })}\n`)
    })
  const requests = {
    start: () => ({
      type: 'start',
      provider: 'claude',
      folder: 'worker-folder',
      prompt: TASK,
      model: 'haiku',
      reasoning: 'low'
    }),
    hidden: () => ({ type: 'start', provider: 'claude', folder: 'hidden-folder', prompt: TASK }),
    close: () => ({ type: 'close', name: worker }),
    resume: () => ({ type: 'resume', name: worker, prompt: 'Go on.' }),
    // The worker's stand-in never connects its channel, so this stays queued.
    mail: () => ({ type: 'send', to: worker, text: 'Status of worker-folder?' }),
    closed: () => ({ type: 'agents', show: 'closed' }),
    workers: () => ({ type: 'agents' })
  }
  for await (const command of createInterface({ input: process.stdin, terminal: false })) {
    const request = requests[command]?.()
    if (!request) continue
    const reply = await ask(request)
    if (reply.worker) worker = reply.worker
    if (command === 'closed') worker = reply.closed?.[0]?.name ?? worker
    const mine = reply.agents?.filter((agent) => agent.yours) ?? []
    if (command === 'workers') worker = mine[0]?.name ?? worker
    print(
      command === 'closed'
        ? `Closed workers: ${reply.closed?.length}`
        : command === 'workers'
          ? `Open workers: ${mine.length}`
          : `${command}: ${reply.ok ? 'ok' : reply.error}`
    )
  }
}
