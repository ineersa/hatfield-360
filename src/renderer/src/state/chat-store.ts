import { create } from 'zustand'
import type {
  ChatCommand,
  ChatConfigId,
  ChatConfigOption,
  ChatEvent,
  ChatImage
} from '../../../shared/chat-agent-api'
import type { ChatProvider } from '../../../shared/settings-api'
import { expandPromptReferences } from '../../../shared/chat-references'
import { editorPromptContext } from './editor-selection'
import { useEditorTabStore } from './editor-tab-store'
import { useNotificationStore } from './notification-store'
import { useShellLayoutStore } from './shell-layout-store'
import {
  applyChatEvent,
  type ChatItem,
  withPermissionAnswer,
  withUserMessage
} from './chat-transcript'

/** How the chat names its agent; the setting's names are longer ("Claude Code"). */
const AGENT_NAMES: Record<ChatProvider, string> = { claude: 'Claude', hatfield: 'Hatfield' }

/** Where the chat is: starting the agent, waiting for a prompt, running a turn, or gone. */
type ChatStatus = 'none' | 'starting' | 'ready' | 'busy' | 'ended'

type ChatState = {
  open: boolean
  /** Counts the chats asked for: the prompt box starts empty for each, not when one's start answers. */
  start: number
  chatId: string | null
  /** The running chat's agent, as it was started; null until its start answers. */
  agent: string | null
  status: ChatStatus
  items: ChatItem[]
  configOptions: ChatConfigOption[]
  /** The commands the chat's agent advertises, offered when the prompt starts with `/`. */
  commands: ChatCommand[]
  /** Whether the chat's agent takes images in a prompt. */
  images: boolean
  /** A problem with the last action (a prompt that couldn't expand, a failed start). */
  error: string | null
  /** Follows the chats' events from main; returns the unsubscribe. */
  connect: () => () => void
  /** New Chat (Ctrl/Cmd+Shift+L): opens the panel with a new chat, ending the one it had. */
  openNewChat: () => void
  /** Closes the panel, ending its chat. */
  close: () => void
  newChat: () => void
  /**
   * Sends the prompt; rejects when it didn't go (no chat, a reference with nothing to expand, or
   * main refused it), taking its message back out of the conversation.
   */
  send: (text: string, images?: ChatImage[]) => Promise<void>
  /** Shows a problem with the prompt being written (an image that can't be attached). */
  reportComposer: (message: string) => void
  stop: () => void
  answerPermission: (requestId: string, optionId: string | null, label: string) => void
  setConfig: (configId: ChatConfigId, value: string) => void
  generateMap: () => void
  editMap: () => void
  /** Opens a reply's resolved file in the editor, at the line and column it gave. */
  openReference: (path: string, line: number | null, column: number | null) => void
}

/** A refused prompt or map request: its turn never started, so the chat takes the next one. */
const refused =
  (action: string, chatId: string) =>
  (error: unknown): void => {
    report(action)(error)
    const { chatId: current, status } = useChatStore.getState()
    if (current === chatId && status === 'busy') useChatStore.setState({ status: 'ready' })
  }

const report =
  (action: string) =>
  (error: unknown): void => {
    console.error(`${action} failed:`, error)
    useChatStore.setState({
      error: `${action} failed: ${error instanceof Error ? error.message : String(error)}`
    })
  }

/** Counts chat starts, so only the latest one's chat is kept. */
let starts = 0
/** Events that came before the start they belong to answered: an agent can fail at once. */
let early: ChatEvent[] = []

function receive(event: ChatEvent): void {
  const state = useChatStore.getState()
  if (event.chatId !== state.chatId) {
    if (state.chatId === null && state.status === 'starting') early.push(event)
    return
  }
  const set = useChatStore.setState
  const items = applyChatEvent(state.items, event, state.agent ?? 'The agent')
  switch (event.kind) {
    case 'ready':
      set({
        items,
        status: 'ready',
        configOptions: event.configOptions,
        images: event.images,
        commands: event.commands
      })
      return
    case 'config':
      set({ items, configOptions: event.configOptions })
      return
    case 'commands':
      set({ items, commands: event.commands })
      return
    case 'turn-end':
      set({ items, status: 'ready' })
      return
    case 'ended':
      set({ items, status: 'ended' })
      return
    default:
      set({ items })
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  open: false,
  start: 0,
  chatId: null,
  agent: null,
  status: 'none',
  items: [],
  configOptions: [],
  commands: [],
  images: false,
  error: null,
  connect: () => window.desktop.subscribeChatEvents(receive),
  openNewChat: () => {
    // One tool window at a time on the right.
    useNotificationStore.setState({ panelOpen: false })
    set({ open: true })
    get().newChat()
  },
  close: () => {
    const start = ++starts
    early = []
    const { chatId } = get()
    set({
      open: false,
      start,
      chatId: null,
      agent: null,
      status: 'none',
      items: [],
      configOptions: [],
      commands: [],
      images: false,
      error: null
    })
    if (chatId !== null) window.desktop.endChat(chatId).catch(() => undefined)
  },
  newChat: () => {
    const previous = get().chatId
    const start = ++starts
    early = []
    set({
      start,
      chatId: null,
      agent: null,
      status: 'starting',
      items: [],
      configOptions: [],
      commands: [],
      images: false,
      error: null
    })
    if (previous !== null) window.desktop.endChat(previous).catch(() => undefined)
    window.desktop
      .startChat(null)
      .then(({ chatId, provider }) => {
        // Closed, or a newer chat asked for, while this one started.
        if (start === starts && get().open) {
          set({ chatId, agent: AGENT_NAMES[provider] })
          for (const event of early.splice(0)) receive(event)
        } else window.desktop.endChat(chatId).catch(() => undefined)
      })
      .catch((error: unknown) => {
        if (start !== starts) return
        set({ status: 'none' })
        report('Starting the chat')(error)
      })
  },
  send: async (text, images = []) => {
    const { chatId, status } = get()
    if (chatId === null || status !== 'ready' || (text.trim() === '' && images.length === 0))
      throw new Error('The chat is not ready for a message.')
    const expanded = expandPromptReferences(text, editorPromptContext())
    if (!expanded.ok) {
      set({ error: expanded.error })
      throw new Error(expanded.error)
    }
    const items = withUserMessage(get().items, text, images)
    const sent = items.at(-1)
    set({ items, status: 'busy', error: null })
    try {
      await window.desktop.sendChatPrompt(chatId, { text: expanded.text, images })
    } catch (error) {
      refused('Sending the message', chatId)(error)
      if (get().chatId === chatId)
        set((state) => ({ items: state.items.filter((item) => item !== sent) }))
      throw error
    }
  },
  reportComposer: (message) => set({ error: message }),
  stop: () => {
    const { chatId } = get()
    if (chatId !== null) window.desktop.stopChat(chatId).catch(report('Stopping'))
  },
  answerPermission: (requestId, optionId, label) => {
    const { chatId } = get()
    if (chatId === null) return
    set((state) => ({ items: withPermissionAnswer(state.items, requestId, label) }))
    window.desktop
      .answerChatPermission(chatId, requestId, optionId)
      .catch(report('Answering the request'))
  },
  setConfig: (configId, value) => {
    const { chatId } = get()
    if (chatId !== null)
      window.desktop.setChatConfig(chatId, configId, value).catch(report('Changing the setting'))
  },
  generateMap: () => {
    const { chatId, status } = get()
    if (chatId === null || status !== 'ready') return
    set((state) => ({
      items: withUserMessage(state.items, 'Generate the workspace map'),
      status: 'busy',
      error: null
    }))
    window.desktop.generateWorkspaceMap(chatId).catch(refused('Generating the map', chatId))
  },
  editMap: () => {
    window.desktop
      .workspaceMapFile()
      .then((file) => {
        useShellLayoutStore.getState().showFiles()
        useEditorTabStore.getState().open(file)
      })
      .catch(report('Opening the map'))
  },
  openReference: (path, line, column) => {
    useShellLayoutStore.getState().showFiles()
    const start = column === null ? 0 : column - 1
    useEditorTabStore.getState().open(path, { line: line ?? 1, start, end: start, focus: true })
  }
}))
