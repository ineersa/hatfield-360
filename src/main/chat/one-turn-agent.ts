import {
  type InitializeResponse,
  type McpServer as AcpMcpServer,
  McpOverAcpProvider,
  type NewSessionRequest,
  type RequestPermissionResponse
} from '@agentclientprotocol/sdk/unstable'
import { fromMcpServer } from '@agentclientprotocol/sdk/experimental/mcp-server'
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import type { ChatConfigId, ChatConfigOption } from '../../shared/chat-agent-api'
import { isPlainObject } from '../../shared/plain-object'
import {
  CHAT_PROVIDERS,
  type ChatProvider,
  type CommitMessageProvider
} from '../../shared/settings-api'
import {
  type AcpAgentProcess,
  requireHatfieldSystemPrompt,
  startAcpAgent,
  stopAcpAgent
} from './acp-agent-process'
import type { ChatAgentCommand } from './chat-agent-launch'
import {
  hatfieldBriefSessionRequest,
  hatfieldSessionRequest,
  newSessionRequest,
  READ_TOOLS
} from './chat-session-options'
import { chatConfigOptions } from './chat-session-updates'

const FILE_DIFF_TOOL = 'file_diff'
const MCP_SERVER = 'hatfield'
/** How Claude Code names the app's tool in a tool call. */
const FILE_DIFF_CALL = `mcp__${MCP_SERVER}__${FILE_DIFF_TOOL}`

const FILE_DIFF_DESCRIPTION =
  "The diff of one file of the commit, cut when long. Only for a file whose name and line counts don't say what changed."

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }

/**
 * What one turn takes: the prompt, the settings it runs on, and what it may use. A commit message
 * may ask for a file's diff, and may run on Hatfield; hunk answers run on Claude Code and may read
 * the repository. An Attention brief runs on the chat agent (Hatfield only when it promises an
 * isolated session), may use nothing at all, and runs only on the model and effort chosen.
 */
export type AgentTurn = {
  prompt: string
  model: string
  effort: string
} & (
  | {
      purpose: 'commit-message'
      provider: CommitMessageProvider
      diff: (path: string) => Promise<string>
    }
  | { purpose: 'hunk-answers' }
  | { purpose: 'attention-brief'; provider: ChatProvider }
)

/** How the agent ended the turn, and the text it answered with. */
export type AgentReply = { stopReason: string; text: string }

const STOPPED: AgentReply = { stopReason: 'cancelled', text: '' }

/** What a step resolves to once the user has stopped the message. */
const STOP = Symbol('stop')

const message = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message)
      : String(error)

/** The tool a call is for, as Claude Code names it in the call's `_meta`. */
function toolName({ _meta: meta }: { _meta?: Record<string, unknown> | null }): unknown {
  const claudeCode = meta?.claudeCode
  return isPlainObject(claudeCode) ? claudeCode.toolName : undefined
}

/** Rejects once the process has exited, with what it printed. */
function exitOf(process: AcpAgentProcess): Promise<never> {
  const exited = new Promise<never>((_resolve, reject) => {
    const failed = (error: Error): void => {
      const detail = process.stderr.length > 0 ? `\n\n${process.stderr.join('\n')}` : ''
      reject(new Error(`${error.message}${detail}`))
    }
    process.child.once('error', failed)
    process.child.once('exit', (code, signal) =>
      failed(new Error(`The agent exited (${signal ?? `code ${code ?? '?'}`}).`))
    )
  })
  exited.catch(() => undefined)
  return exited
}

/** The app's one tool for the agent: a file's diff, served by `diff`. */
function diffServer(diff: (path: string) => Promise<string>): ReturnType<typeof fromMcpServer> {
  return fromMcpServer(() => {
    const server = new McpServer({ name: MCP_SERVER, version: '1.0.0' })
    server.registerTool(
      FILE_DIFF_TOOL,
      {
        description: FILE_DIFF_DESCRIPTION,
        inputSchema: z.object({ path: z.string().min(1).max(4096) })
      },
      async ({ path }) => {
        try {
          return { content: [{ type: 'text', text: (await diff(path)) || 'No changes.' }] }
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: message(error) }] }
        }
      }
    )
    return server
  })
}

/** Whether a turn may run the tool a permission request is for. */
const allowed = (turn: AgentTurn, tool: unknown): boolean =>
  turn.purpose === 'commit-message'
    ? tool === FILE_DIFF_CALL
    : turn.purpose === 'hunk-answers' && typeof tool === 'string' && READ_TOOLS.includes(tool)

/** Why the app itself refused a turn, in its own words: fit to show as it is. */
export class TurnRefused extends Error {}

/** `setup` was cancelled before the prompt was sent: the agent got nothing of it. */
export class SetupStopped extends Error {}

/** A tool-free turn whose agent calls a tool anyway is not trusted with the rest of it. */
const TOOL_CALLED = 'The agent tried to use a tool, so the turn was stopped and its answer dropped.'

/**
 * The setting a tool-free turn must run on, refused when the agent doesn't offer it, or (`applied`)
 * doesn't run on it once set: the turn never runs on another model or effort.
 */
export function requireBriefSetting(
  provider: ChatProvider,
  options: ChatConfigOption[],
  configId: ChatConfigId,
  value: string,
  applied: boolean
): void {
  // Hatfield's settings left empty mean its own default; Claude Code's always name one.
  if (provider === 'hatfield' && value === '') return
  const option = options.find((each) => each.id === configId)
  if (
    applied ? option?.currentValue === value : option?.options.some((each) => each.value === value)
  )
    return
  const name = CHAT_PROVIDERS.find(({ value: each }) => each === provider)?.name ?? provider
  throw new TurnRefused(
    `${name} can’t run on the chat ${configId} chosen in Settings, so nothing was sent. Choose another in Settings.`
  )
}

/** The only extension field an isolated Hatfield sets on its override capability. */
const HATFIELD_ISOLATION = 'hatfield.isolation'

/**
 * Whether Hatfield promises an isolated session: its override system prompt mode carries
 * `_meta["hatfield.isolation"]` exactly `{"version": 1}`. Then a session gets only the client's
 * instructions and prompt: none of Hatfield's own context, tools, extensions or history. Anything
 * else (append only, an override without it, another shape or version) is no promise.
 */
export function hatfieldIsolated(initialized: InitializeResponse): boolean {
  const { _meta: meta = null } =
    initialized.agentCapabilities?.sessionCapabilities?.systemPrompt?.mode?.override ?? {}
  const isolation = isPlainObject(meta) ? meta[HATFIELD_ISOLATION] : undefined
  return (
    isPlainObject(isolation) && Object.keys(isolation).length === 1 && isolation['version'] === 1
  )
}

const HATFIELD_NOT_ISOLATED =
  'This Hatfield can’t promise a brief session without its own instructions, tools or history, so nothing was sent. Update Hatfield, or choose Claude Code as the chat agent in Settings.'

/** The provider a turn runs on: hunk answers only ever on Claude Code. */
const turnProvider = (turn: AgentTurn): ChatProvider =>
  turn.purpose === 'commit-message' || turn.purpose === 'attention-brief' ? turn.provider : 'claude'

/**
 * The session a turn asks for: a brief on Hatfield its isolated override session, Hatfield's other
 * turns its appending one, and Claude Code's its own.
 */
export function oneTurnSessionRequest(
  turn: AgentTurn,
  cwd: string,
  mcpServers: AcpMcpServer[]
): NewSessionRequest {
  if (turnProvider(turn) === 'claude')
    return newSessionRequest({
      cwd,
      additionalDirectories: [],
      instructions: '',
      mcpServers,
      purpose: turn.purpose
    })
  return turn.purpose === 'attention-brief'
    ? hatfieldBriefSessionRequest(cwd)
    : hatfieldSessionRequest({
        cwd,
        additionalDirectories: [],
        instructions: '',
        purpose: 'commit-message'
      })
}

/** The agent to start: its command and its folder. */
type OneTurnAgent = { command: ChatAgentCommand; cwd: string }

/**
 * Starts the agent, has it answer one prompt and stops it: nothing runs between turns.
 * Cancelling `signal` returns at once, `cancelled`, without waiting for the agent. Cancelling
 * `setup` before the prompt is sent rejects at once with `SetupStopped`; once it is sent, `setup`
 * changes nothing. Hatfield gets the diffs in its prompt instead of the file_diff tool, which it
 * can't be offered.
 */
export async function runOneTurn(
  { command, cwd }: OneTurnAgent,
  turn: AgentTurn,
  signal: AbortSignal,
  setup?: AbortSignal
): Promise<AgentReply> {
  const unprompted = (): void => {
    if (setup?.aborted === true) throw new SetupStopped()
  }
  if (signal.aborted) return STOPPED
  unprompted()
  const agentProvider = turnProvider(turn)
  const toolFree = turn.purpose === 'attention-brief'
  const refused = new AbortController()
  const calledTool = new Promise<never>((_resolve, reject) =>
    refused.signal.addEventListener('abort', () => reject(new TurnRefused(TOOL_CALLED)), {
      once: true
    })
  )
  calledTool.catch(() => undefined)
  const provider = new McpOverAcpProvider()
  let sessionId: string | null = null
  let text = ''
  const process = startAcpAgent(command, cwd, (app) =>
    app
      .onRequest('mcp/message', provider.handleRequest)
      .onNotification('session/update', ({ params }) => {
        const { update } = params
        if (
          toolFree &&
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
        )
          refused.abort()
        if (
          params.sessionId === sessionId &&
          update.sessionUpdate === 'agent_message_chunk' &&
          update.content.type === 'text'
        )
          text += update.content.text
      })
      // Only the turn's own tools exist in the session: they may run, nothing else.
      .onRequest('session/request_permission', ({ params }) => {
        if (toolFree) refused.abort()
        if (params.sessionId !== sessionId) return CANCELLED
        if (!allowed(turn, toolName(params.toolCall))) return CANCELLED
        const allow = params.options.find((option) => option.kind === 'allow_once')
        return allow ? { outcome: { outcome: 'selected', optionId: allow.optionId } } : CANCELLED
      })
  )
  const { agent } = process
  const exited = exitOf(process)
  const stop = new Promise<typeof STOP>((resolve) =>
    signal.addEventListener('abort', () => resolve(STOP), { once: true })
  )
  const setupStop = new Promise<never>((_resolve, reject) =>
    setup?.addEventListener('abort', () => reject(new SetupStopped()), { once: true })
  )
  setupStop.catch(() => undefined)
  /** The request's outcome, or the agent's exit when it went away under it; a stop wins over both. */
  const step = async <T>(request: Promise<T>, prompted = false): Promise<T | typeof STOP> => {
    try {
      return await Promise.race([
        request,
        exited,
        stop,
        calledTool,
        ...(prompted ? [] : [setupStop])
      ])
    } catch (error) {
      if (process.connectionLost.aborted) await Promise.race([exited, stop])
      throw error
    }
  }
  try {
    const initialized = await step(
      agent.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'hatfield-360', version: '1' }
      })
    )
    if (initialized === STOP) return STOPPED
    // A brief never runs on a Hatfield that only appends to its own instructions.
    if (toolFree && agentProvider === 'hatfield') {
      if (!hatfieldIsolated(initialized)) throw new TurnRefused(HATFIELD_NOT_ISOLATED)
    } else if (agentProvider === 'hatfield') requireHatfieldSystemPrompt(initialized)
    const mcpServers =
      turn.purpose === 'commit-message' && agentProvider !== 'hatfield'
        ? [
            provider.registerServer(agent, {
              name: MCP_SERVER,
              handler: diffServer(turn.diff).handler
            }).declaration
          ]
        : []
    const session = await step(
      agent.request('session/new', oneTurnSessionRequest(turn, cwd, mcpServers))
    )
    if (session === STOP) return STOPPED
    let options = chatConfigOptions(session.configOptions)
    const wanted: [ChatConfigId, string][] = [
      ['model', turn.model],
      ['effort', turn.effort]
    ]
    for (const [configId, value] of wanted) {
      if (toolFree) requireBriefSetting(agentProvider, options, configId, value, false)
      const option = options.find((each) => each.id === configId)
      if (!option || option.currentValue === value) continue
      // A value the agent doesn't offer leaves its own default.
      if (!option.options.some((choice) => choice.value === value)) continue
      const response = await step(
        agent.request('session/set_config_option', {
          sessionId: session.sessionId,
          configId,
          value
        })
      )
      if (response === STOP) return STOPPED
      options = chatConfigOptions(response.configOptions)
    }
    if (toolFree)
      for (const [configId, value] of wanted)
        requireBriefSetting(agentProvider, options, configId, value, true)
    // A stop that came with the last answer still keeps the prompt from being sent.
    if (signal.aborted) return STOPPED
    unprompted()
    sessionId = session.sessionId
    const response = await step(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: turn.prompt }]
      }),
      true
    )
    return response === STOP ? STOPPED : { stopReason: response.stopReason, text }
  } finally {
    stopAcpAgent(process.child, agentProvider)
  }
}

/** An agent's options: `models` as first offered, `options` once the model was to be set. */
export type AgentOptionsRead = {
  models: ChatConfigOption | undefined
  options: ChatConfigOption[]
  /** The agent's error when it refused the model it offered; `options` are then the first ones. */
  refused?: unknown
}

/**
 * The model and effort options the agent's new session offers, with `model` chosen first when it
 * is one of them, since the efforts depend on the model. The session is never prompted: Hatfield
 * deletes it when its input closes, and Claude Code's is a brief's, unpersisted and without tools.
 */
export async function agentConfigOptions(
  { command, cwd }: OneTurnAgent,
  provider: ChatProvider,
  model: string,
  signal: AbortSignal
): Promise<AgentOptionsRead> {
  signal.throwIfAborted()
  const process = startAcpAgent(command, cwd, (app) =>
    app.onRequest('session/request_permission', () => CANCELLED)
  )
  const { agent } = process
  const exited = exitOf(process)
  const stopped = new Promise<never>((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true })
  )
  stopped.catch(() => undefined)
  /** The request's outcome, or the agent's exit, with what it printed, when it went away under it; a stop wins. */
  const step = async <T>(request: Promise<T>): Promise<T> => {
    try {
      return await Promise.race([request, exited, stopped])
    } catch (error) {
      if (process.connectionLost.aborted) await Promise.race([exited, stopped])
      throw error
    }
  }
  try {
    const initialized = await step(
      agent.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'hatfield-360', version: '1' }
      })
    )
    if (provider === 'hatfield') requireHatfieldSystemPrompt(initialized)
    const session = await step(
      agent.request(
        'session/new',
        provider === 'hatfield'
          ? { cwd, mcpServers: [] }
          : newSessionRequest({
              cwd,
              additionalDirectories: [],
              instructions: '',
              mcpServers: [],
              purpose: 'attention-brief'
            })
      )
    )
    let options = chatConfigOptions(session.configOptions)
    const models = options.find((option) => option.id === 'model')
    let refused: unknown
    if (
      models &&
      models.currentValue !== model &&
      models.options.some((choice) => choice.value === model)
    ) {
      try {
        const response = await step(
          agent.request('session/set_config_option', {
            sessionId: session.sessionId,
            configId: 'model',
            value: model
          })
        )
        options = chatConfigOptions(response.configOptions)
      } catch (error) {
        // Stopped or gone, the agent answered nothing.
        if (signal.aborted || process.connectionLost.aborted) throw error
        refused = error
      }
    }
    return {
      models,
      options: options.filter((option) => option.id === 'model' || option.id === 'effort'),
      refused
    }
  } finally {
    stopAcpAgent(process.child, provider)
  }
}
