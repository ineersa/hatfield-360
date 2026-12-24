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
import { rememberFocusBeforeQuestion } from '@/components/chat/chat-focus'
import { terminalTabControllers } from '@/components/terminal/terminal-tab-controllers'
import { chatFolderHolding, chatFolders, type ChatFolder } from './chat-folders'
import { editorPromptContext } from './editor-selection'
import { useEditorTabStore } from './editor-tab-store'
import { useNotificationStore } from './notification-store'
import { useShellLayoutStore } from './shell-layout-store'
import { useTerminalStore } from './terminal-store'
import { useWorkspaceStore } from './workspace-store'
import { useWorktreeStore } from './worktree-store'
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

/** What waits for the user's yes before it discards the conversation. */
type PendingChange = { kind: 'new-chat' } | { kind: 'folder'; folder: string }

type ChatState = {
  /** A chat is mounted: its panel keeps the conversation and draft while hidden. */
  open: boolean
  /** Its panel is shown, unless the Notifications panel covers it. */
  visible: boolean
  /** The workspace file the chat was started in; null for the default workspace. */
  workspaceFile: string | null
  /** The folder the chat runs in: the one asked for, then the one main started it in. */
  folder: string | null
  /** The folder the user picked; new chats start there while the workspace has it. */
  chosen: string | null
  /** Bumped to give the prompt box the keys. */
  focusRequest: number
  pending: PendingChange | null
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
  /** Shows the chat over Notifications and focuses its prompt, starting one if there is none to come back to. */
  show: () => void
  /** Hides the panel (Close Chat, Toggle Chat, the Chat button); the chat goes on until a new one replaces it. */
  hide: () => void
  /** New Chat (Ctrl/Cmd+Alt+Shift+L, the + button): shows a new chat, asking first while a turn runs. */
  requestNewChat: () => void
  /** Moves the chat to another folder: at once while nothing was sent, else asking to start over. */
  chooseFolder: (folder: string) => void
  /** Runs the change waiting for the user's yes. */
  confirmPending: () => void
  cancelPending: () => void
  /** Ends the chat and starts another in the chosen folder; `keepDraft` keeps the prompt box's text. */
  newChat: (options?: { keepDraft?: boolean }) => void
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

/** The open workspace's chat folders. */
function currentChatFolders(): ChatFolder[] {
  return chatFolders(
    useWorkspaceStore.getState().workspace?.folders ?? [],
    useWorktreeStore.getState().projects
  )
}

/** Where the user is working: the active editor file in Files and Search, the active terminal in Agents. */
function workingPath(): string | null {
  const { activeView, settingsOpen } = useShellLayoutStore.getState()
  if (settingsOpen) return null
  if (activeView === 'files' || activeView === 'search')
    return useEditorTabStore.getState().activePath
  if (activeView !== 'agents') return null
  const { tabs, activeTabId } = useTerminalStore.getState()
  const tab = tabs.find((candidate) => candidate.id === activeTabId)
  return tab ? (terminalTabControllers.get(tab.id)?.activeCwd() ?? tab.cwd) : null
}

/** The folder a new chat starts in: the user's pick while it is a choice, else where they work, else the first. */
function newChatFolder(chosen: string | null, choices: ChatFolder[]): string | null {
  if (chosen !== null && choices.some((choice) => choice.path === chosen)) return chosen
  const working = workingPath()
  return (working === null ? null : chatFolderHolding(working, choices)) ?? choices[0]?.path ?? null
}

/** One tool window at a time on the right. */
const closeNotifications = (): void => useNotificationStore.setState({ panelOpen: false })

/** Whether starting over loses something the user did: a message sent, or a turn running. */
const conversationStarted = ({ items, status }: ChatState): boolean =>
  status === 'busy' || items.some((item) => item.kind === 'user')

const currentWorkspaceFile = (): string | null =>
  useWorkspaceStore.getState().workspace?.file ?? null

/** An agent that failed or died before anything was asked: there is no conversation to come back to. */
const neverStarted = (state: ChatState): boolean =>
  (state.status === 'none' || state.status === 'ended') && !conversationStarted(state)

/** A chat of another workspace, whose agent works in that one's folders; a running turn is never dropped. */
const leftBehind = ({ workspaceFile, status }: ChatState): boolean =>
  status !== 'busy' && workspaceFile !== currentWorkspaceFile()

/** Puts the panel on screen, over Notifications, with the keys in its prompt box. */
function reveal(): void {
  closeNotifications()
  useChatStore.setState(({ focusRequest }) => ({
    open: true,
    visible: true,
    focusRequest: focusRequest + 1
  }))
}

export const useChatStore = create<ChatState>((set, get) => ({
  open: false,
  visible: false,
  workspaceFile: null,
  folder: null,
  chosen: null,
  focusRequest: 0,
  pending: null,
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
  show: () => {
    const before = get()
    reveal()
    if (!before.open) before.newChat()
    else if (before.visible) return
    else if (leftBehind(before)) before.newChat()
    else if (neverStarted(before)) before.newChat({ keepDraft: true })
  },
  hide: () => set({ visible: false }),
  requestNewChat: () => {
    const { open, status } = get()
    if (!open || status !== 'busy') {
      reveal()
      get().newChat()
      return
    }
    // The question takes the keys; the prompt box gets them back once it is answered.
    closeNotifications()
    rememberFocusBeforeQuestion()
    set({ visible: true, pending: { kind: 'new-chat' } })
  },
  chooseFolder: (folder) => {
    const state = get()
    if (folder === state.folder) return
    if (conversationStarted(state)) {
      rememberFocusBeforeQuestion()
      set({ pending: { kind: 'folder', folder } })
    } else {
      set({ chosen: folder })
      state.newChat({ keepDraft: true })
    }
  },
  confirmPending: () => {
    const { pending } = get()
    if (pending === null) return
    set({ pending: null, ...(pending.kind === 'folder' ? { chosen: pending.folder } : {}) })
    get().newChat()
  },
  cancelPending: () => set({ pending: null }),
  newChat: ({ keepDraft = false } = {}) => {
    const previous = get().chatId
    const start = ++starts
    early = []
    const folder = newChatFolder(get().chosen, currentChatFolders())
    set({
      ...(keepDraft ? {} : { start }),
      workspaceFile: currentWorkspaceFile(),
      folder,
      pending: null,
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
      .startChat(folder)
      .then(({ chatId, provider, cwd }) => {
        // A newer chat may have been asked for while this one started.
        if (start === starts) {
          // Main starts in the first folder when the asked one left the workspace meanwhile.
          set({ chatId, agent: AGENT_NAMES[provider], folder: cwd })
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
