import {
  CHAT_AGENT_CHANNELS,
  CHAT_CONFIG_IDS,
  CHAT_REFERENCE_CAP,
  type AgentChoicesOutcome,
  type ChatConfigId
} from '../../shared/chat-agent-api'
import type { ChatProvider } from '../../shared/settings-api'
import { agentChoices, askableModel, choicesRefusal } from '../chat/agent-choices'
import { chatAgentHost } from '../chat/chat-agent-host'
import { chatPrompt } from '../chat/chat-prompt'
import { TurnRefused } from '../chat/one-turn-agent'
import { GITHUB_AUTH_ENV } from '../github/attention-brief'
import { checkSettingValue } from '../settings/settings-document'
import { readAgentOptions } from './commit-message-ipc'
import { handleTrusted } from './trusted-ipc'

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw new Error('Expected an id')
  return value
}

/** A permission option's id, as the agent wrote it (Hatfield's are its labels, such as "✅ Allow"). */
function optionId(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > 128)
    throw new Error('Expected an option id')
  return value
}

function configId(value: unknown): ChatConfigId {
  const found = CHAT_CONFIG_IDS.find((candidate) => candidate === value)
  if (!found) throw new Error('Unknown chat setting')
  return found
}

function paths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > CHAT_REFERENCE_CAP) throw new Error('Expected paths')
  return value.map((path: unknown) => {
    if (typeof path !== 'string' || path === '' || path.length > 4096 || path.includes('\0'))
      throw new Error('Expected a path')
    return path
  })
}

/** Fixed words for an agent whose choices can't be read: its own error could quote paths, settings or tokens. */
const CHOICES_FAILED: Record<ChatProvider, string> = {
  claude:
    "Claude Code's models couldn't be read. Check that it is installed and logged in (run claude in a terminal and use /login), and its launch profile.",
  hatfield:
    "Hatfield's models couldn't be read. Check that it is installed and up to date, and its launch profile."
}

/** An agent that hasn't listed its choices by then is stopped, so Settings can offer to try again. */
const CHOICES_LIMIT_MS = 60_000

async function choices(
  sender: Electron.WebContents,
  requestedProvider: unknown,
  requestedModel: unknown
): Promise<AgentChoicesOutcome> {
  const provider = checkSettingValue('chat.provider', requestedProvider)
  // An id that can't be asked about is refused without quoting it.
  if (requestedModel !== null && !askableModel(provider, requestedModel))
    throw new Error('Expected a model id.')
  try {
    const read = await readAgentOptions(sender, 'chat', provider, requestedModel ?? '', {
      refusal: (profile) => choicesRefusal(provider, profile),
      unsetEnv: GITHUB_AUTH_ENV,
      limit: AbortSignal.timeout(CHOICES_LIMIT_MS)
    })
    return agentChoices(provider, read, requestedModel)
  } catch (error) {
    return {
      ok: false,
      error: error instanceof TurnRefused ? error.message : CHOICES_FAILED[provider],
      models: []
    }
  }
}

export function registerChatAgentIpc(): void {
  handleTrusted(CHAT_AGENT_CHANNELS.start, (event, cwd) => {
    if (cwd !== null && typeof cwd !== 'string') throw new Error('Expected a folder or null')
    return chatAgentHost.start(event.sender, cwd)
  })
  handleTrusted(CHAT_AGENT_CHANNELS.prompt, (_event, chatId, prompt) => {
    const { text, images } = chatPrompt(prompt)
    chatAgentHost.chat(id(chatId)).prompt(text, images)
  })
  handleTrusted(CHAT_AGENT_CHANNELS.answerPermission, (_event, chatId, requestId, option) => {
    chatAgentHost
      .chat(id(chatId))
      .answerPermission(id(requestId), option === null ? null : optionId(option))
  })
  handleTrusted(CHAT_AGENT_CHANNELS.setConfig, (_event, chatId, config, value) => {
    if (typeof value !== 'string' || value.length > 128) throw new Error('Expected a value')
    return chatAgentHost.setConfig(id(chatId), configId(config), value)
  })
  handleTrusted(CHAT_AGENT_CHANNELS.stop, (_event, chatId) => {
    chatAgentHost.chat(id(chatId)).stop()
  })
  handleTrusted(CHAT_AGENT_CHANNELS.end, (_event, chatId) => {
    chatAgentHost.end(id(chatId))
  })
  handleTrusted(CHAT_AGENT_CHANNELS.generateMap, (_event, chatId) => {
    chatAgentHost.chat(id(chatId)).generateMap()
  })
  handleTrusted(CHAT_AGENT_CHANNELS.mapFile, () => chatAgentHost.mapFile())
  handleTrusted(CHAT_AGENT_CHANNELS.choices, (event, provider, model) =>
    choices(event.sender, provider, model)
  )
  handleTrusted(CHAT_AGENT_CHANNELS.resolvePaths, (_event, chatId, requested) =>
    chatAgentHost.resolvePaths(id(chatId), paths(requested))
  )
}
