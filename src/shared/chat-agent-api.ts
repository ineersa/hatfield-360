import type { ChatProvider } from './settings-api'
/** A session setting the agent offers (permission mode, model, effort) and its choices. */
export type ChatConfigOption = {
  id: ChatConfigId
  name: string
  currentValue: string
  options: { value: string; name: string; description: string | null }[]
}

/** A model or effort the agent offers: the id Settings save, and what to call it. */
export type AgentChoice = { value: string; name: string }

/**
 * What Settings show of the selected chat agent's choices: nothing else of its session comes along.
 * `efforts` are those of the model asked for, none when the agent doesn't offer it (`modelOffered`).
 */
type AgentChoices = { modelOffered: boolean; models: AgentChoice[]; efforts: AgentChoice[] }

/** The agent's choices, or why they couldn't be read, in the app's own words, with any models it did list. */
export type AgentChoicesOutcome =
  | ({ ok: true } & AgentChoices)
  | { ok: false; error: string; models: AgentChoice[] }

/** The only agent settings the panel shows; others the agent offers are left alone. */
export const CHAT_CONFIG_IDS = ['mode', 'model', 'effort'] as const
export type ChatConfigId = (typeof CHAT_CONFIG_IDS)[number]

export type ChatToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export type ChatPermissionOption = {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

/** The image types a prompt may carry: those Claude reads. */
export const CHAT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export type ChatImageType = (typeof CHAT_IMAGE_TYPES)[number]

/** Claude's limit for one image, which it counts on the image's base64 text. */
export const CHAT_IMAGE_MAX_BASE64 = 5 * 1024 * 1024

/** The largest image file that fits CHAT_IMAGE_MAX_BASE64 once encoded (3.75 MB). */
export const CHAT_IMAGE_MAX_BYTES = (CHAT_IMAGE_MAX_BASE64 / 4) * 3

export const CHAT_IMAGE_TOO_LARGE = 'Images must be 3.75 MB or smaller.'

/**
 * All of one prompt's images together, as base64. The ACP adapter ends the session on a message
 * over 32 MiB, so this leaves room for the text and the JSON around them.
 */
export const CHAT_PROMPT_IMAGES_MAX_BASE64 = 20 * 1024 * 1024

export const CHAT_PROMPT_IMAGES_TOO_LARGE = "One message's images must add up to 15 MB or less."

/** The most images one prompt carries. */
export const CHAT_IMAGE_CAP = 10

/** An image sent with a prompt; `data` is its bytes in base64. Main reads the type from the bytes. */
export type ChatImage = { mediaType: ChatImageType; data: string }

export type ChatPrompt = { text: string; images: ChatImage[] }

/** Why a turn ended, as the agent reports it, or `error` when it failed. */
export type ChatStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'max_turn_requests'
  | 'refusal'
  | 'cancelled'
  | 'error'

/** What happens in a chat, in order; the renderer builds the conversation from these. */
/** A command the chat's agent advertises; the prompt `/<name> …` runs it. */
export type ChatCommand = { name: string; description: string; hint: string | null }

/** The most commands one chat keeps; an agent that advertises more has the rest left out. */
export const CHAT_COMMAND_CAP = 200

export type ChatEventBody =
  /** `images`: whether the agent takes images in a prompt. */
  | {
      kind: 'ready'
      configOptions: ChatConfigOption[]
      images: boolean
      commands: ChatCommand[]
    }
  | { kind: 'text'; text: string }
  | { kind: 'thought'; text: string }
  /** A tool call appears, or changes: fields left out keep their last value. */
  | {
      kind: 'tool'
      toolCallId: string
      title?: string
      status?: ChatToolStatus
      input?: string
      output?: string
    }
  | {
      kind: 'permission'
      requestId: string
      toolCallId: string
      title: string
      options: ChatPermissionOption[]
    }
  | { kind: 'permission-settled'; requestId: string }
  | { kind: 'config'; configOptions: ChatConfigOption[] }
  /** The agent's commands now, replacing the ones it advertised before. */
  | { kind: 'commands'; commands: ChatCommand[] }
  | { kind: 'turn-end'; stopReason: ChatStopReason }
  /** The workspace map turn wrote its block into the map file. */
  | { kind: 'map-written'; file: string }
  | { kind: 'error'; message: string }
  /** The session is gone (ended, or the agent exited); New chat starts another. */
  | { kind: 'ended' }

export type ChatEvent = ChatEventBody & { chatId: string }

/** How many file references one reply may resolve at once; more stay text. */
export const CHAT_REFERENCE_CAP = 200

export const CHAT_AGENT_CHANNELS = {
  start: 'chat-agent:start',
  prompt: 'chat-agent:prompt',
  answerPermission: 'chat-agent:answer-permission',
  setConfig: 'chat-agent:set-config',
  stop: 'chat-agent:stop',
  end: 'chat-agent:end',
  generateMap: 'chat-agent:generate-map',
  mapFile: 'chat-agent:map-file',
  resolvePaths: 'chat-agent:resolve-paths',
  choices: 'chat-agent:choices',
  event: 'chat-agent:event'
} as const

export type ChatAgentApi = {
  /**
   * Ends any running chat and starts a new session in `cwd` (a workspace folder or worktree), on
   * the agent Settings chose; it answers with the folder it used, the first one for any other.
   */
  startChat: (
    cwd: string | null
  ) => Promise<{ chatId: string; provider: ChatProvider; cwd: string }>
  /** Text, images or both. */
  sendChatPrompt: (chatId: string, prompt: ChatPrompt) => Promise<void>
  /** `optionId` null cancels the request. */
  answerChatPermission: (
    chatId: string,
    requestId: string,
    optionId: string | null
  ) => Promise<void>
  setChatConfig: (chatId: string, configId: ChatConfigId, value: string) => Promise<void>
  /** Cancels the running turn and any command it runs; the chat continues with the next prompt. */
  stopChat: (chatId: string) => Promise<void>
  endChat: (chatId: string) => Promise<void>
  /** Runs the workspace map turn, shown in this chat, and writes its block into the map file. */
  generateWorkspaceMap: (chatId: string) => Promise<void>
  /** The workspace's map file, created empty when missing so it can be opened. */
  workspaceMapFile: () => Promise<string>
  /**
   * The files a reply's paths name, each resolved against the chat's folder and the workspace
   * folders, in order; null for one that isn't a file inside them.
   */
  resolveChatPaths: (chatId: string, paths: string[]) => Promise<(string | null)[]>
  /**
   * The models and efforts the agent offers, from a short session of its launch profile that is
   * never prompted; the efforts are those of `model`, none for null (no model to ask about).
   */
  chatAgentChoices: (provider: ChatProvider, model: string | null) => Promise<AgentChoicesOutcome>
  subscribeChatEvents: (callback: (event: ChatEvent) => void) => () => void
}
