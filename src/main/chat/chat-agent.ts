import {
  type ClientContext,
  type ContentBlock,
  McpOverAcpProvider,
  type RequestPermissionResponse,
  type SessionConfigOption
} from '@agentclientprotocol/sdk/unstable'
import {
  fromMcpServer,
  type McpServerAdapter
} from '@agentclientprotocol/sdk/experimental/mcp-server'
import { McpServer } from '@modelcontextprotocol/server'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as z from 'zod'
import {
  type ChatCommand,
  type ChatConfigId,
  type ChatConfigOption,
  type ChatEvent,
  type ChatEventBody,
  type ChatImage,
  type ChatStopReason
} from '../../shared/chat-agent-api'
import type { ChatProvider } from '../../shared/settings-api'
import { requireHatfieldSystemPrompt, startAcpAgent, stopAcpAgent } from './acp-agent-process'
import type { ChatAgentCommand } from './chat-agent-launch'
import { chatConfigOptions, chatEventsFor, permissionOptions } from './chat-session-updates'
import {
  hatfieldSessionRequest,
  MAP_PROMPT,
  newSessionRequest,
  PLAYBOOK_TOOL,
  PLAYBOOK_TOOL_DESCRIPTION
} from './chat-session-options'
import type { WorkspaceMapFile } from './workspace-map-file'

/** What a chat needs from the rest of the app, given when it starts. */
export type ChatSetup = {
  /** The agent the chat runs on, Claude Code when not given; only Claude Code gets the playbook. */
  provider?: ChatProvider
  /** Builds the agent's command from its launch profile; a failure shows in the chat. */
  command: () => Promise<ChatAgentCommand>
  cwd: string
  additionalDirectories: string[]
  mapFile: WorkspaceMapFile
  /** The panel's last model and effort, applied when the agent offers them. */
  preferred: { model: string; effort: string }
}

type PendingPermission = {
  resolve: (response: RequestPermissionResponse) => void
  /** The options the agent offered; the untrusted renderer may answer only with one of these. */
  optionIds: string[]
}

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }

const message = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message)
      : String(error)

/** One chat: its own adapter process and ACP session, ended with the chat. */
export class ChatAgentSession {
  readonly id = randomUUID()
  private child: ChildProcess | null = null
  private agent: ClientContext | null = null
  /** Aborts when the connection to the agent closes. */
  private connectionLost: AbortSignal | null = null
  private sessionId: string | null = null
  private mapSessionId: string | null = null
  /** A map turn's session is being made; `mapStopped` once Stop came for it meanwhile. */
  private mapStarting = false
  private mapStopped = false
  private mapReply = ''
  private configOptions: ChatConfigOption[] = []
  /** The chat session's commands, kept until `ready` carries them, then sent as they change. */
  private commands: ChatCommand[] = []
  private announced = false
  /** Whether the agent said it takes images in a prompt. */
  private images = false
  private readonly permissions = new Map<string, PendingPermission>()
  private stderr: string[] = []
  private playbook: McpServerAdapter | null = null
  private ended = false

  constructor(
    private readonly setup: ChatSetup,
    private readonly emit: (event: ChatEvent) => void,
    private readonly onChosen: (configId: ChatConfigId, value: string) => void
  ) {}

  /** Starts the agent and the session; failures are reported as chat events, never thrown. */
  async open(): Promise<void> {
    try {
      const command = await this.setup.command()
      if (this.ended) return
      const agent = this.spawn(command)
      const initialized = await agent.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'hatfield-360', version: '1' }
      })
      this.images = initialized.agentCapabilities?.promptCapabilities?.image === true
      if (this.setup.provider === 'hatfield') requireHatfieldSystemPrompt(initialized)
      const instructions = await this.setup.mapFile.instructions()
      const session = await agent.request(
        'session/new',
        this.setup.provider === 'hatfield'
          ? // Hatfield refuses MCP over ACP, which serves the playbook.
            hatfieldSessionRequest({
              cwd: this.setup.cwd,
              additionalDirectories: this.setup.additionalDirectories,
              instructions,
              purpose: 'chat'
            })
          : newSessionRequest({
              cwd: this.setup.cwd,
              additionalDirectories: this.setup.additionalDirectories,
              instructions,
              mcpServers: [
                this.provider.registerServer(agent, {
                  name: 'hatfield',
                  handler: this.playbookServer().handler
                }).declaration
              ],
              purpose: 'chat'
            })
      )
      if (this.ended) return
      this.sessionId = session.sessionId
      this.configOptions = chatConfigOptions(session.configOptions)
      await this.applyDefaults()
      this.announced = true
      this.send({
        kind: 'ready',
        configOptions: this.configOptions,
        images: this.images,
        commands: this.commands
      })
    } catch (error) {
      if (this.connectionLost?.aborted) await this.exited()
      this.fail(error)
    }
  }

  prompt(text: string, images: ChatImage[] = []): void {
    const { agent, sessionId } = this.ready()
    if (images.length > 0 && !this.images) throw new Error("This agent doesn't take images.")
    const prompt: ContentBlock[] = [
      ...(text.trim() === '' ? [] : [{ type: 'text' as const, text }]),
      ...images.map((image) => ({
        type: 'image' as const,
        mimeType: image.mediaType,
        data: image.data
      }))
    ]
    void agent.request('session/prompt', { sessionId, prompt }).then(
      (response) => this.send({ kind: 'turn-end', stopReason: response.stopReason }),
      (error: unknown) => this.turnFailed(error)
    )
  }

  answerPermission(requestId: string, optionId: string | null): void {
    const pending = this.permissions.get(requestId)
    if (!pending) return
    if (optionId !== null && !pending.optionIds.includes(optionId))
      throw new Error("The agent didn't offer that answer.")
    this.permissions.delete(requestId)
    pending.resolve(optionId === null ? CANCELLED : { outcome: { outcome: 'selected', optionId } })
    this.send({ kind: 'permission-settled', requestId })
  }

  async setConfig(configId: ChatConfigId, value: string): Promise<void> {
    const { agent, sessionId } = this.ready()
    const option = this.configOptions.find((each) => each.id === configId)
    if (!option?.options.some((choice) => choice.value === value))
      throw new Error(`The agent doesn't offer ${value} for ${configId}.`)
    const response = await agent.request('session/set_config_option', {
      sessionId,
      configId,
      value
    })
    this.updateConfig(response.configOptions)
    if (configId !== 'mode') this.onChosen(configId, value)
  }

  /** Cancels the running turn (the chat's or the map's); pending permission requests end cancelled. */
  stop(): void {
    const { agent } = this.ready()
    for (const id of [this.sessionId, this.mapSessionId]) {
      if (id) void agent.notify('session/cancel', { sessionId: id })
    }
    // A map turn whose session is still being made has nothing to cancel yet: it never starts.
    if (this.mapStarting) this.mapStopped = true
    for (const requestId of Array.from(this.permissions.keys()))
      this.answerPermission(requestId, null)
  }

  /** Runs the map turn in a separate read-only session, shown in this chat, and writes its block. */
  generateMap(): void {
    const { agent } = this.ready()
    this.mapStarting = true
    this.mapStopped = false
    void (async () => {
      const session = await agent.request(
        'session/new',
        // Hatfield has no read-only tool set: only the prompt keeps its map turn from editing.
        this.setup.provider === 'hatfield'
          ? hatfieldSessionRequest({
              cwd: this.setup.cwd,
              additionalDirectories: this.setup.additionalDirectories,
              instructions: '',
              purpose: 'map'
            })
          : newSessionRequest({
              cwd: this.setup.cwd,
              additionalDirectories: this.setup.additionalDirectories,
              instructions: '',
              mcpServers: [],
              purpose: 'map'
            })
      )
      this.mapStarting = false
      if (this.mapStopped) {
        void agent.request('session/close', { sessionId: session.sessionId }).catch(() => undefined)
        this.send({ kind: 'turn-end', stopReason: 'cancelled' })
        return
      }
      this.mapSessionId = session.sessionId
      this.mapReply = ''
      try {
        await this.runMapTurn(agent, session.sessionId)
      } finally {
        this.mapSessionId = null
        await agent
          .request('session/close', { sessionId: session.sessionId })
          .catch(() => undefined)
      }
    })().catch((error: unknown) => {
      this.mapStarting = false
      this.turnFailed(error)
    })
  }

  private async runMapTurn(agent: ClientContext, sessionId: string): Promise<void> {
    const model = this.configOptions.find((option) => option.id === 'model')?.currentValue
    if (model) {
      await agent.request('session/set_config_option', {
        sessionId,
        configId: 'model',
        value: model
      })
    }
    const response = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: MAP_PROMPT }]
    })
    if (response.stopReason === 'end_turn' && this.mapReply.trim()) {
      const file = await this.setup.mapFile.writeMap(this.mapReply)
      this.send({ kind: 'map-written', file })
    }
    this.send({ kind: 'turn-end', stopReason: response.stopReason })
  }

  /** Ends the chat and its agent process. */
  end(): void {
    if (this.ended) return
    this.ended = true
    for (const pending of this.permissions.values()) pending.resolve(CANCELLED)
    this.permissions.clear()
    void this.playbook?.close()
    if (this.child) stopAcpAgent(this.child, this.setup.provider ?? 'claude')
    this.emit({ chatId: this.id, kind: 'ended' })
  }

  /** Settles once the agent process has exited, or at once when it never started. */
  exited(): Promise<void> {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    return new Promise((resolve) => child.once('exit', () => resolve()))
  }

  private readonly provider = new McpOverAcpProvider()

  private spawn(command: ChatAgentCommand): ClientContext {
    const started = startAcpAgent(command, this.setup.cwd, (app) =>
      app
        .onRequest('mcp/message', this.provider.handleRequest)
        .onNotification('session/update', ({ params }) => {
          if (
            params.sessionId === this.mapSessionId &&
            params.update.sessionUpdate === 'agent_message_chunk' &&
            params.update.content.type === 'text'
          )
            this.mapReply += params.update.content.text
          // Agents advertise commands right after session/new, maybe before its answer is read:
          // the chat's session is then the only one.
          const chatSession = params.sessionId === (this.sessionId ?? params.sessionId)
          const early =
            this.sessionId === null && params.update.sessionUpdate === 'available_commands_update'
          if (
            params.sessionId !== this.sessionId &&
            params.sessionId !== this.mapSessionId &&
            !early
          )
            return
          for (const body of chatEventsFor(params.update)) {
            // The map session's settings and commands aren't the chat's.
            if ((body.kind === 'config' || body.kind === 'commands') && !chatSession) continue
            if (body.kind === 'config') this.configOptions = body.configOptions
            if (body.kind === 'commands') {
              this.commands = body.commands
              if (!this.announced) continue
            }
            this.send(body)
          }
        })
        .onRequest('session/request_permission', ({ params }) => {
          if (this.ended) return CANCELLED
          const requestId = randomUUID()
          return new Promise<RequestPermissionResponse>((resolve) => {
            const options = permissionOptions(params.options)
            this.permissions.set(requestId, {
              resolve,
              optionIds: options.map((option) => option.optionId)
            })
            this.send({
              kind: 'permission',
              requestId,
              toolCallId: params.toolCall.toolCallId,
              title: params.toolCall.title ?? 'Permission needed',
              options
            })
          })
        })
    )
    const { child } = started
    this.child = child
    this.stderr = started.stderr
    child.on('error', (error) => this.fail(error))
    child.on('exit', (code, signal) => {
      if (this.ended) return
      this.fail(new Error(`The agent exited (${signal ?? `code ${code ?? '?'}`}).`))
    })
    this.connectionLost = started.connectionLost
    this.agent = started.agent
    return started.agent
  }

  private playbookServer(): McpServerAdapter {
    const mapFile = this.setup.mapFile
    this.playbook = fromMcpServer(() => {
      const server = new McpServer({ name: 'hatfield', version: '1.0.0' })
      server.registerTool(
        PLAYBOOK_TOOL,
        {
          description: PLAYBOOK_TOOL_DESCRIPTION,
          inputSchema: z.object({ text: z.string().min(1).max(1000) })
        },
        async ({ text }) => {
          const saved = await mapFile.saveToPlaybook(text)
          return saved
            ? { content: [{ type: 'text', text: 'Saved to the playbook.' }] }
            : {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: 'The playbook is full. Tell the user to remove old entries with Edit map before saving more.'
                  }
                ]
              }
        }
      )
      return server
    })
    return this.playbook
  }

  /** The panel's last model and effort, and auto mode, where the agent offers them. */
  private async applyDefaults(): Promise<void> {
    const wanted: [ChatConfigId, string][] = [
      ['model', this.setup.preferred.model],
      ['effort', this.setup.preferred.effort],
      ['mode', 'auto']
    ]
    const { agent, sessionId } = this.ready()
    for (const [configId, value] of wanted) {
      const option = this.configOptions.find((each) => each.id === configId)
      if (!option || option.currentValue === value) continue
      if (!option.options.some((choice) => choice.value === value)) continue
      const response = await agent.request('session/set_config_option', {
        sessionId,
        configId,
        value
      })
      this.configOptions = chatConfigOptions(response.configOptions)
    }
  }

  private updateConfig(options: SessionConfigOption[]): void {
    this.configOptions = chatConfigOptions(options)
    this.send({ kind: 'config', configOptions: this.configOptions })
  }

  private ready(): { agent: ClientContext; sessionId: string } {
    if (this.ended || !this.agent || !this.sessionId) throw new Error('The chat is not running.')
    return { agent: this.agent, sessionId: this.sessionId }
  }

  private turnFailed(error: unknown): void {
    if (this.ended) return
    // A lost connection means the agent went away: its exit, with what it printed, explains it.
    if (this.connectionLost?.aborted) {
      void this.exited().then(() => this.fail(error))
      return
    }
    this.send({ kind: 'error', message: message(error) })
    this.send({ kind: 'turn-end', stopReason: 'error' satisfies ChatStopReason })
  }

  private fail(error: unknown): void {
    if (this.ended) return
    const detail = this.stderr.length > 0 ? `\n\n${this.stderr.join('\n')}` : ''
    const text = `${message(error)}${detail}`
    const hint =
      this.setup.provider !== 'hatfield' && /\b(auth\w*|log ?in|credentials?|401)\b/i.test(text)
        ? '\n\nLog in to Claude Code: run `claude` in a terminal and use /login, then start a new chat.'
        : ''
    this.send({ kind: 'error', message: `${text}${hint}` })
    this.end()
  }

  private send(body: ChatEventBody): void {
    if (!this.ended) this.emit({ ...body, chatId: this.id })
  }
}
