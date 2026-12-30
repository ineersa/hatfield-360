// The `h360` Claude Code channel: Claude starts it over stdio, it relays the agent's mail to and from the app.
import { connect, type Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { Server } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import {
  MAIL_APP_SENDER,
  MAIL_LEAD_ADDRESS,
  MAIL_MAX_TEXT_LENGTH,
  MAIL_PROVIDERS,
  type MailAgent,
  parseMailReply,
  type MailMessage,
  type MailReply,
  type MailRequest
} from './agent-mail-protocol'
import { CHANNEL_INSTRUCTIONS } from './channel-instructions'
import { workerReceipt } from './worker-notices'

// Claude Code registers a channel only on the 2025 handshake; the SDK otherwise offers 2026-07-28.
const CHANNEL_PROTOCOL_VERSIONS = ['2025-11-25']

const nameParameter = {
  name: { type: 'string', description: 'The worker name, as start_worker or list_peers shows it.' }
}
const launchParameters = {
  model: {
    type: 'string',
    description: "The provider's model name, overriding the configured one."
  },
  reasoning: {
    type: 'string',
    description: "The provider's reasoning or effort level, overriding the configured one."
  }
}

const PEER_TOOLS = [
  {
    name: 'list_peers',
    description:
      'List your peers: the other assistants open in Hatfield 360 panes that you can message, with name, provider, project, conversation title and state (working, idle, needs-input, unknown, starting). The entry with "you": true is you; workers show their lead, and your own workers are marked "yours". show "closed" or "all" also lists your closed workers that resume_worker can reopen, and a lead also gets the folders start_worker accepts. show "recent" lists instead the saved conversations of the last 14 days in those folders that start_worker can open by session: session ID, provider, folder, title and last activity.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        show: {
          type: 'string',
          enum: ['open', 'closed', 'all', 'recent'],
          description:
            'Which peers to list: open (default), closed workers, all, or recent saved conversations start_worker can open.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'message_peer',
    description: `Send a message to a peer open in Hatfield 360, by the name list_peers shows, or "${MAIL_LEAD_ADDRESS}" for a worker's lead. An idle peer starts working on it; a busy one sees it during its current turn.`,
    inputSchema: {
      type: 'object' as const,
      properties: {
        to: { type: 'string', description: 'The recipient peer name, such as "heron-482".' },
        text: { type: 'string', maxLength: MAIL_MAX_TEXT_LENGTH, description: 'The message.' },
        reply_to: {
          type: 'string',
          description: 'The message_id of the message you are answering, if any.'
        }
      },
      required: ['to', 'text'],
      additionalProperties: false
    }
  }
]

const LEAD_TOOLS = [
  {
    name: 'start_worker',
    description:
      'Start a worker: a new assistant in its own Hatfield 360 pane, in a project folder of the open workspace, with your prompt as its first turn. With session, the worker opens that saved conversation instead, with its history, and your prompt is its next turn. Returns its name, provider and requested settings (use read_worker for reported effective settings). You are told when its turn finishes, with a reply preview.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        provider: {
          type: 'string',
          enum: [...MAIL_PROVIDERS],
          description: 'Which assistant to start.'
        },
        folder: {
          type: 'string',
          description: 'A project folder name, as list_peers lists it under folders.'
        },
        prompt: {
          type: 'string',
          maxLength: MAIL_MAX_TEXT_LENGTH,
          description:
            'The task: everything the worker needs, since it starts without your context.'
        },
        session: {
          type: 'string',
          description:
            'A saved conversation to open as the worker, by its provider session ID, as list_peers with show "recent" lists it. It must be of this provider and folder, not open in a pane, and nobody\'s worker.'
        },
        ...launchParameters
      },
      required: ['provider', 'folder', 'prompt'],
      additionalProperties: false
    }
  },
  {
    name: 'resume_worker',
    description:
      'Reopen one of your closed workers with its conversation, in the same folder and under the same name. Without a prompt it opens idle.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...nameParameter,
        prompt: {
          type: 'string',
          maxLength: MAIL_MAX_TEXT_LENGTH,
          description: 'A new turn for it, if any.'
        },
        ...launchParameters
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'stop_worker',
    description:
      "Interrupt one of your workers' current turn. It stays open and idle with its conversation. Only while it is working.",
    inputSchema: {
      type: 'object' as const,
      properties: nameParameter,
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'read_worker',
    description:
      'Read your own worker’s status, reply or transcript. Status includes provider, requested settings (model and reasoning as passed to start_worker/resume_worker, or null if not recorded), reported contextUsed (tokens and percent), model, reasoning (effective effort), and background counts (subagents, scripts, schedules); unavailable values are explicit and null is never 0. Pages are bounded; pass nextCursor to continue. Tool output is omitted by default.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...nameParameter,
        view: { type: 'string', enum: ['status', 'reply', 'transcript'] },
        cursor: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 4000 },
        include_tool_output: { type: 'boolean' }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'close_worker',
    description:
      'Close one of your workers and its pane, which frees a slot. resume_worker can reopen it later.',
    inputSchema: {
      type: 'object' as const,
      properties: nameParameter,
      required: ['name'],
      additionalProperties: false
    }
  }
]

type Result = Extract<MailReply, { type: 'result' }>
type Body<R = Exclude<MailRequest, { type: 'hello' }>> = R extends unknown ? Omit<R, 'id'> : never
type Hello = { name: string; worker: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

let mail: Socket | undefined
let ready: Promise<Hello | null> | undefined
let nextId = 1
const waiting = new Map<number, (result: Result | null) => void>()

function pushEvent(message: MailMessage): void {
  if (message.from === MAIL_APP_SENDER)
    void server.notification({ method: 'notifications/tools/list_changed' }).catch(() => undefined)
  void server
    .notification({
      method: 'notifications/claude/channel',
      params: {
        content: message.text,
        meta: {
          from: message.from,
          ...(message.to ? { to: message.to } : {}),
          ...(message.cc ? { cc: message.cc } : {}),
          message_id: message.id,
          ...(message.replyTo ? { reply_to: message.replyTo } : {})
        }
      }
    })
    .catch(() => undefined)
}

/** Connects with the launch credentials Claude inherited from the app; null when the app isn't reachable. */
function connectMail(): Promise<Hello | null> {
  const {
    H360_MAIL_ENDPOINT: endpoint,
    H360_STATUS_LAUNCH_ID: launchId,
    H360_STATUS_TOKEN: token
  } = process.env
  if (!endpoint || !launchId || !token) return Promise.resolve(null)
  return new Promise((resolve) => {
    const socket = connect(endpoint)
    let hello: Hello | null = null
    socket.on('error', () => resolve(null))
    socket.on('close', () => {
      mail = undefined
      ready = undefined
      for (const settle of waiting.values()) settle(null)
      waiting.clear()
      resolve(hello)
    })
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ type: 'hello', launchId, token })}\n`)
    })
    createInterface({ input: socket }).on('line', (line) => {
      let input: unknown
      try {
        input = JSON.parse(line)
      } catch {
        return
      }
      const reply = parseMailReply(input)
      if (!reply) return
      if (reply.type === 'hello') {
        if (reply.ok) {
          hello = { name: reply.name, worker: reply.worker }
          mail = socket
        }
        resolve(hello)
      } else if (reply.type === 'mail') pushEvent(reply.message)
      else {
        waiting.get(reply.id)?.(reply)
        waiting.delete(reply.id)
      }
    })
  })
}

async function request(body: Body) {
  ready ??= connectMail()
  if (!(await ready) || !mail) return null
  const socket = mail
  const id = nextId++
  return new Promise<Result | null>((resolve) => {
    waiting.set(id, resolve)
    socket.write(`${JSON.stringify({ ...body, id })}\n`)
  })
}

/** A restored pane can change roles after connecting; the current roster is authoritative. */
async function listTools() {
  const result = await request({ type: 'agents' })
  const self =
    result?.ok && 'agents' in result ? result.agents.find((agent) => agent.you) : undefined
  return { tools: self && !self.worker ? [...PEER_TOOLS, ...LEAD_TOOLS] : PEER_TOOLS }
}

const text = (value: string, isError = false) => ({
  content: [{ type: 'text' as const, text: value }],
  ...(isError ? { isError: true } : {})
})

const UNAVAILABLE = text(
  'Hatfield 360 messaging is unavailable: this session was not started from Hatfield 360, or the app has closed.',
  true
)

const ERRORS: Record<string, string> = {
  'unknown-recipient': 'No peer you can see has that name. Run list_peers to see the names.',
  self: 'That name is you.',
  'mailbox-full': "That peer's mailbox is full: it has 100 unread messages.",
  invalid:
    'The request was refused: text and prompts must be non-empty, and model and reasoning plain names.',
  'rate-limited':
    'Refused: you sent that peer more than 30 messages in 10 minutes. Stop and check whether you are in a loop.',
  'lead-closed':
    "Your lead's pane is closed, so the message can't be delivered or copied to it. It reaches the lead again once the user resumes the lead's conversation.",
  'not-a-lead': 'Workers cannot start, resume, stop or close workers.',
  'ownership-conflict':
    'Another live lead owns this conversation, or multiple live panes claim it with no owner. Close duplicate panes or return to your original conversation. Your existing worker group remains owned by this pane.',
  'workers-off': 'Workers are turned off in Hatfield 360 Settings.',
  'cap-reached':
    'You have as many open workers as Settings allows. Close one with close_worker first.',
  'no-session':
    "Your session hasn't reported to Hatfield 360 yet. Try again after your current turn.",
  'unknown-provider': 'The provider must be "claude", "hatfield" or "agy".',
  'provider-off':
    'That provider is turned off in Hatfield 360 Settings. Use another one, or ask the user to turn it on.',
  'unknown-folder':
    'That is not a project folder of the open workspace. Run list_peers to see the folders you can use.',
  'unknown-worker':
    'You have no worker by that name. Run list_peers with show "all" to see your open and closed workers.',
  'not-your-worker': 'That peer is not one of your workers.',
  'not-working': 'That worker is not working, so there is no turn to stop.',
  pinned: 'The user pinned that worker, so it stays open.',
  'launch-failed': 'Hatfield 360 could not open the worker pane.',
  'unknown-session':
    'No saved conversation from the last 14 days has that session ID. Run list_peers with show "recent" to see the ones you can open.',
  'session-elsewhere':
    'That conversation was saved with another provider or in another folder. Pass the provider and folder list_peers with show "recent" shows for it.',
  'session-open':
    "That conversation is open in a pane now, so it can't be opened as a worker. Message that peer instead, or ask the user to close its pane.",
  'session-closed-worker':
    'That conversation is one of your closed workers. Reopen it with resume_worker; list_peers with show "closed" shows its name.',
  'session-other-lead': "That conversation is another lead's worker, so you can't open it."
}

const refusal = (result: Result) =>
  text((!result.ok && ERRORS[result.error]) || 'The request was refused.', true)

function optionalString(
  args: Record<string, unknown>,
  key: string,
  as = key
): Record<string, string> {
  const value = args[key]
  return typeof value === 'string' && value ? { [as]: value } : {}
}

async function workerTool(body: Body) {
  const result = await request(body)
  if (!result) return UNAVAILABLE
  if (!result.ok || !('worker' in result)) return refusal(result)
  switch (body.type) {
    case 'start':
      return text(
        workerReceipt(
          body.session === undefined ? 'start' : 'open-session',
          result.worker,
          'provider' in result ? result.provider : undefined,
          'requested' in result ? result.requested : undefined
        )
      )
    case 'resume':
      return text(
        workerReceipt(
          'resume',
          result.worker,
          'provider' in result ? result.provider : undefined,
          'requested' in result ? result.requested : undefined
        )
      )
    case 'stop':
      return text(`Stopped ${result.worker}'s turn. It is open and idle.`)
    default:
      return text(`Closed worker ${result.worker}.`)
  }
}

async function callTool(params: unknown) {
  const name = isRecord(params) ? params.name : undefined
  const args = isRecord(params) && isRecord(params.arguments) ? params.arguments : {}
  if (name === 'list_peers') {
    const { show } = args
    const result = await request({
      type: 'agents',
      ...(show === 'open' || show === 'closed' || show === 'all' || show === 'recent'
        ? { show }
        : {})
    })
    if (!result) return UNAVAILABLE
    if (!result.ok || !('agents' in result)) return text('Could not list the peers.', true)
    return text(
      JSON.stringify(
        {
          peers: result.agents.map(compactAgent),
          ...(result.closed
            ? { closed: result.closed.map((worker) => ({ ...worker, closed: true })) }
            : {}),
          ...(result.folders ? { folders: result.folders } : {}),
          ...(result.recent ? { recent: result.recent } : {})
        },
        null,
        2
      )
    )
  }
  if (name === 'message_peer') {
    if (typeof args.to !== 'string' || typeof args.text !== 'string')
      return text('message_peer needs "to" and "text".', true)
    const result = await request({
      type: 'send',
      to: args.to,
      text: args.text,
      ...optionalString(args, 'reply_to', 'replyTo')
    })
    if (!result) return UNAVAILABLE
    if (!result.ok || !('messageId' in result)) return refusal(result)
    return text(
      result.delivered
        ? `Delivered to ${args.to} (message_id ${result.messageId}). Its answer, if any, arrives as a channel event; you don't need to wait for it.`
        : `Queued for ${args.to} (message_id ${result.messageId}): its channel isn't connected yet. It is delivered when it connects, or returned to you after an hour.`
    )
  }
  if (name === 'start_worker') {
    const { provider, folder, prompt } = args
    if (typeof provider !== 'string' || typeof folder !== 'string' || typeof prompt !== 'string')
      return text('start_worker needs "provider", "folder" and "prompt".', true)
    return workerTool({
      type: 'start',
      provider,
      folder,
      prompt,
      ...optionalString(args, 'session'),
      ...optionalString(args, 'model'),
      ...optionalString(args, 'reasoning')
    })
  }
  if (name === 'read_worker') {
    if (typeof args.name !== 'string') return text('read_worker needs "name".', true)
    const result = await request({
      type: 'read',
      name: args.name,
      ...(args.view === 'status' || args.view === 'reply' || args.view === 'transcript'
        ? { view: args.view }
        : {}),
      ...optionalString(args, 'cursor'),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      ...(typeof args.include_tool_output === 'boolean'
        ? { includeToolOutput: args.include_tool_output }
        : {})
    })
    if (!result) return UNAVAILABLE
    if (!result.ok && result.error === 'invalid')
      return text(
        'Invalid read request or stale cursor. Check the view and limit; restart from the first page without a cursor.',
        true
      )
    if (!result.ok && result.error === 'rate-limited')
      return text('Another worker read is in progress. Try again after it finishes.', true)
    return result.ok && 'reading' in result ? text(JSON.stringify(result.reading)) : refusal(result)
  }
  if (name === 'resume_worker' || name === 'stop_worker' || name === 'close_worker') {
    if (typeof args.name !== 'string') return text(`${name} needs "name".`, true)
    if (name === 'resume_worker')
      return workerTool({
        type: 'resume',
        name: args.name,
        ...optionalString(args, 'prompt'),
        ...optionalString(args, 'model'),
        ...optionalString(args, 'reasoning')
      })
    return workerTool({ type: name === 'stop_worker' ? 'stop' : 'close', name: args.name })
  }
  return text(`Unknown tool ${String(name)}.`, true)
}

function compactAgent(agent: MailAgent) {
  return {
    name: agent.name,
    ...(agent.you ? { you: true } : {}),
    ...(agent.yours ? { yours: true } : {}),
    ...(agent.worker ? { worker: true, lead: agent.lead } : {}),
    provider: agent.provider,
    project: agent.project,
    cwd: agent.cwd,
    title: agent.title,
    state: agent.state,
    ...(agent.receiving ? {} : { receiving: false })
  }
}

const server = new Server(
  { name: 'h360', version: '1.0.0' },
  {
    capabilities: { experimental: { 'claude/channel': {} }, tools: { listChanged: true } },
    instructions: CHANNEL_INSTRUCTIONS,
    supportedProtocolVersions: CHANNEL_PROTOCOL_VERSIONS
  }
)
server.setRequestHandler('tools/list', () => listTools())
server.setRequestHandler('tools/call', (call) => callTool(call.params))
// Connect once initialized, so mail already waiting is delivered before the agent first asks.
server.setNotificationHandler('notifications/initialized', () => {
  ready ??= connectMail()
})
process.stdin.on('close', () => process.exit(0))
void server.connect(new StdioServerTransport())
