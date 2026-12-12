import { FilePen, ImagePlus, Map as MapIcon, Plus, X } from 'lucide-react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import {
  Confirmation,
  ConfirmationAccepted,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationTitle
} from '@/components/ai-elements/confirmation'
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton
} from '@/components/ai-elements/conversation'
import { Message, MessageContent } from '@/components/ai-elements/message'
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  type PromptInputMessage,
  PromptInputProvider,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments,
  usePromptInputController
} from '@/components/ai-elements/prompt-input'
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from '@/components/ai-elements/tool'
import type { ToolState } from '@/components/ai-elements/ui-parts'
import { fileName } from '@/components/editor/editor-tab-labels'
import { SIDE_PANEL_HANDLE_WIDTH, PanelResizeHandle } from '@/components/shell/PanelResizeHandle'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { ConfigPicker } from '@/components/chat/ConfigPicker'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { cssFontFamily } from '@/lib/css-font-family'
import { appShortcutLabel } from '@/lib/keymap-match'
import { chatFolders, type ChatFolder } from '@/state/chat-folders'
import { useChatStore } from '@/state/chat-store'
import { useKeymapStore } from '@/state/keymap-store'
import type { ChatItem } from '@/state/chat-transcript'
import { useSettingsStore } from '@/state/settings-store'
import { SIDE_PANEL_MIN_WIDTH, useShellLayoutStore } from '@/state/shell-layout-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useWorktreeStore } from '@/state/worktree-store'
import {
  CHAT_IMAGE_CAP,
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_TOO_LARGE,
  CHAT_IMAGE_TYPES,
  CHAT_PROMPT_IMAGES_MAX_BASE64,
  CHAT_PROMPT_IMAGES_TOO_LARGE,
  type ChatConfigId,
  type ChatImage,
  type ChatToolStatus
} from '../../../../shared/chat-agent-api'
import { ChatMarkdown } from './ChatMarkdown'
import { rememberFocusBeforeChat, takeFocusBeforeQuestion } from './chat-focus'

function IconButton({
  label,
  onClick,
  disabled = false,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className="text-muted-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

const TOOL_STATE: Record<ChatToolStatus, ToolState> = {
  pending: 'input-streaming',
  in_progress: 'input-available',
  completed: 'output-available',
  failed: 'output-error'
}

function Item({ item, live }: { item: ChatItem; live: boolean }): React.JSX.Element {
  const answer = useChatStore((state) => state.answerPermission)
  const agent = useChatStore((state) => state.agent) ?? 'The agent'
  switch (item.kind) {
    case 'user':
      return (
        <Message from="user" aria-label="Your message">
          <MessageContent className="whitespace-pre-wrap">
            {item.images.length === 0 ? null : (
              <div className="flex flex-wrap gap-1">
                {item.images.map((image, index) => (
                  <img
                    key={image.id}
                    src={image.url}
                    alt={`Attached image ${index + 1}`}
                    className="max-h-chat-image max-w-full rounded-component object-contain"
                  />
                ))}
              </div>
            )}
            {item.text}
          </MessageContent>
        </Message>
      )
    case 'assistant':
      return (
        <Message from="assistant" aria-label={`${agent}'s reply`}>
          <MessageContent>
            <ChatMarkdown text={item.text} streaming={live} />
          </MessageContent>
        </Message>
      )
    case 'thought':
      return (
        <Reasoning isStreaming={live}>
          <ReasoningTrigger />
          <ReasoningContent>{item.text}</ReasoningContent>
        </Reasoning>
      )
    case 'tool':
      return (
        <Tool role="group" aria-label={`Tool: ${item.title}`}>
          <ToolHeader
            type="dynamic-tool"
            toolName={item.title}
            title={item.title}
            state={TOOL_STATE[item.status]}
          />
          <ToolContent>
            {item.input === null ? null : <ToolInput input={item.input} />}
            <ToolOutput
              output={item.status === 'failed' ? undefined : item.output}
              errorText={item.status === 'failed' ? (item.output ?? 'Failed') : undefined}
            />
          </ToolContent>
        </Tool>
      )
    case 'permission': {
      const chosen = item.options.find((option) => option.name === item.answer)
      return (
        <Confirmation
          role="region"
          aria-label="Permission request"
          state={item.answer === null ? 'approval-requested' : 'approval-responded'}
          approval={
            item.answer === null
              ? { id: item.requestId }
              : { id: item.requestId, approved: chosen?.kind.startsWith('allow') ?? false }
          }
        >
          <ConfirmationTitle>
            Allow <span className="font-mono">{item.title}</span>?
          </ConfirmationTitle>
          <ConfirmationAccepted>
            <p className="type-hint">{item.answer}</p>
          </ConfirmationAccepted>
          <ConfirmationRejected>
            <p className="type-hint">{item.answer}</p>
          </ConfirmationRejected>
          <ConfirmationActions className="flex-wrap justify-start self-start">
            {item.options.map((option) => (
              <ConfirmationAction
                key={option.optionId}
                variant={option.kind.startsWith('allow') ? 'default' : 'outline'}
                onClick={() => answer(item.requestId, option.optionId, option.name)}
              >
                {option.name}
              </ConfirmationAction>
            ))}
          </ConfirmationActions>
        </Confirmation>
      )
    }
  }
  return (
    <p
      role={item.tone === 'error' ? 'alert' : undefined}
      className={cn('type-hint whitespace-pre-wrap', item.tone === 'error' && 'text-error')}
    >
      {item.text}
    </p>
  )
}

const PICKERS: { id: ChatConfigId; label: string }[] = [
  { id: 'mode', label: 'Mode' },
  { id: 'model', label: 'Model' },
  { id: 'effort', label: 'Effort' }
]

/** The folders a chat can run in, and the chat's own while it runs in one the workspace no longer has. */
function useFolderChoices(): ChatFolder[] {
  const chatFolder = useChatStore((state) => state.folder)
  const folders = useWorkspaceStore((state) => state.workspace?.folders)
  const projects = useWorktreeStore((state) => state.projects)
  return useMemo(() => {
    const choices = chatFolders(folders ?? [], projects)
    return chatFolder === null || choices.some((choice) => choice.path === chatFolder)
      ? choices
      : [...choices, { path: chatFolder, name: fileName(chatFolder) }]
  }, [chatFolder, folders, projects])
}

/** The folder or worktree the chat runs in; a workspace of one folder without worktrees has no choice. */
function FolderPicker(): React.JSX.Element | null {
  const folder = useChatStore((state) => state.folder)
  const chooseFolder = useChatStore((state) => state.chooseFolder)
  const choices = useFolderChoices()
  if (folder === null || choices.length < 2) return null
  return (
    <ConfigPicker
      label="Folder"
      value={folder}
      choices={choices.map((choice) => ({ value: choice.path, name: choice.name }))}
      onChange={chooseFolder}
    />
  )
}

/** Asks before New Chat or another folder discards the conversation. */
function PendingChangeDialog({ focusComposer }: { focusComposer: () => void }): React.JSX.Element {
  const pending = useChatStore((state) => state.pending)
  const busy = useChatStore((state) => state.status === 'busy')
  const confirmPending = useChatStore((state) => state.confirmPending)
  const cancelPending = useChatStore((state) => state.cancelPending)
  const choices = useFolderChoices()
  // Kept while the dialog closes, so its text doesn't change as it goes.
  const [shown, setShown] = useState(pending)
  if (pending !== null && pending !== shown) setShown(pending)
  const confirmed = useRef(false)
  const folder =
    shown?.kind === 'folder'
      ? (choices.find((choice) => choice.path === shown.folder)?.name ?? fileName(shown.folder))
      : null
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) cancelPending()
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // No trigger to go back to: the new chat's prompt takes the keys, and a cancel gives them
          // back where they were, else to the prompt.
          event.preventDefault()
          const before = takeFocusBeforeQuestion()
          if (confirmed.current || before === null) focusComposer()
          else before.focus()
          confirmed.current = false
        }}
      >
        <AlertDialogTitle>
          {folder === null ? 'Start a new chat?' : `Start a new chat in ${folder}?`}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {busy
            ? 'The agent is still working. Starting over stops it and ends this conversation.'
            : 'Starting over ends this conversation.'}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            primary
            onClick={() => {
              confirmed.current = true
              confirmPending()
            }}
          >
            New Chat
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ConfigPickers(): React.JSX.Element {
  const options = useChatStore((state) => state.configOptions)
  const setConfig = useChatStore((state) => state.setConfig)
  return (
    <PromptInputTools className="min-w-0 flex-1">
      {PICKERS.map(({ id, label }) => {
        const option = options.find((each) => each.id === id)
        if (!option) return null
        return (
          <ConfigPicker
            key={id}
            label={label}
            value={option.currentValue}
            choices={option.options}
            onChange={(value) => setConfig(id, value)}
          />
        )
      })}
    </PromptInputTools>
  )
}

/** The images waiting in the prompt box, each removable before the message goes. */
function Attachments(): React.JSX.Element | null {
  const { files, remove } = usePromptInputAttachments()
  if (files.length === 0) return null
  return (
    <PromptInputHeader aria-label="Attached images">
      {files.map((file, index) => (
        <div key={file.id} className="group relative">
          <img
            src={file.url}
            alt={file.filename ?? `Image ${index + 1}`}
            className="size-attachment-thumbnail rounded-component border object-cover"
          />
          <button
            type="button"
            aria-label={`Remove ${file.filename ?? `image ${index + 1}`}`}
            onClick={() => remove(file.id)}
            className="absolute -top-1 -right-1 flex rounded-button bg-island text-muted-foreground shadow-sm hover:bg-hover"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      ))}
    </PromptInputHeader>
  )
}

function AttachButton(): React.JSX.Element {
  const { openFileDialog } = usePromptInputAttachments()
  return (
    <PromptInputButton aria-label="Attach Images" tooltip="Attach Images" onClick={openFileDialog}>
      <ImagePlus className="size-4" aria-hidden />
    </PromptInputButton>
  )
}

const DATA_URL = /^data:([^;,]+);base64,(.*)$/

/** The prompt box's attachments as images to send; they arrive as data URLs. */
function promptImages(files: PromptInputMessage['files']): ChatImage[] {
  const images = files.map((file) => {
    const match = DATA_URL.exec(file.url)
    const mediaType = CHAT_IMAGE_TYPES.find((type) => type === match?.[1])
    if (!match || mediaType === undefined || match[2] === undefined)
      throw new Error(`${file.filename ?? 'An image'} couldn't be read.`)
    return { mediaType, data: match[2] }
  })
  if (images.reduce((total, image) => total + image.data.length, 0) > CHAT_PROMPT_IMAGES_MAX_BASE64)
    throw new Error(CHAT_PROMPT_IMAGES_TOO_LARGE)
  return images
}

/** The '/' menu: the agent's commands whose names start with what follows a leading `/`. */
function useCommandMenu() {
  const commands = useChatStore((state) => state.commands)
  const { textInput } = usePromptInputController()
  // The text Escape closed the menu on; typing on opens it again.
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  if (dismissed !== null && textInput.value !== dismissed) setDismissed(null)
  const listId = useId()
  const query = /^\/(\S*)$/.exec(textInput.value)?.[1]?.toLowerCase()
  const matches =
    query === undefined || textInput.value === dismissed
      ? []
      : commands.filter((command) => command.name.toLowerCase().startsWith(query))
  const active = matches.find((command) => command.name === selected) ?? matches[0]
  const choose = (name: string): void => {
    textInput.setInput(`/${name} `)
    setSelected(null)
  }
  // Only while the menu is open: otherwise the keys do what the prompt box does with them.
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (active === undefined || event.nativeEvent.isComposing) return
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = matches[(matches.indexOf(active) + step + matches.length) % matches.length]
      setSelected(next?.name ?? null)
    } else if (event.key === 'Enter' || event.key === 'Tab') choose(active.name)
    else if (event.key === 'Escape') setDismissed(textInput.value)
    else return
    event.preventDefault()
    // Escape here closes the menu, not the turn.
    event.stopPropagation()
  }
  const optionId = (index: number): string => `${listId}-${index}`
  const activeIndex = active === undefined ? -1 : matches.indexOf(active)
  const textarea =
    active === undefined
      ? { onKeyDown }
      : {
          onKeyDown,
          'aria-autocomplete': 'list' as const,
          'aria-controls': listId,
          'aria-activedescendant': optionId(activeIndex)
        }
  const menu =
    active === undefined ? null : (
      <div
        id={listId}
        role="listbox"
        aria-label="Commands"
        className="absolute inset-x-2 bottom-full z-10 max-h-64 overflow-y-auto rounded-popup border border-popover-border bg-popover p-1 shadow-lg"
        // Keeps the focus in the prompt box when a row is clicked.
        onMouseDown={(event) => event.preventDefault()}
      >
        {matches.map((command, index) => (
          <div
            key={command.name}
            id={optionId(index)}
            role="option"
            aria-selected={index === activeIndex}
            ref={index === activeIndex ? (row) => row?.scrollIntoView({ block: 'nearest' }) : null}
            onClick={() => choose(command.name)}
            onPointerMove={() => setSelected(command.name)}
            className="flex cursor-default flex-col rounded-component px-2 py-1 aria-selected:bg-hover"
          >
            <span className="type-body">
              /{command.name}
              {command.hint === null ? null : (
                <span className="text-muted-foreground"> {command.hint}</span>
              )}
            </span>
            {command.description === '' ? null : (
              <span className="type-hint line-clamp-2 text-muted-foreground">
                {command.description}
              </span>
            )}
          </div>
        ))}
      </div>
    )
  return { menu, textarea }
}

function Composer(): React.JSX.Element {
  return (
    <PromptInputProvider>
      <ComposerForm />
    </PromptInputProvider>
  )
}

function ComposerForm(): React.JSX.Element {
  const commandMenu = useCommandMenu()
  const status = useChatStore((state) => state.status)
  const send = useChatStore((state) => state.send)
  const stop = useChatStore((state) => state.stop)
  const images = useChatStore((state) => state.images)
  const reportComposer = useChatStore((state) => state.reportComposer)
  const busy = status === 'busy'
  return (
    <div className="relative shrink-0">
      {commandMenu.menu}
      <PromptInput
        className="p-2"
        accept={CHAT_IMAGE_TYPES.join(',')}
        multiple
        maxFiles={images ? CHAT_IMAGE_CAP : 0}
        maxFileSize={CHAT_IMAGE_MAX_BYTES}
        onError={({ code, files }) =>
          reportComposer(
            `${
              code === 'accept'
                ? 'Only PNG, JPEG, GIF and WebP images can be attached.'
                : code === 'max_file_size'
                  ? CHAT_IMAGE_TOO_LARGE
                  : images
                    ? `A message can carry at most ${CHAT_IMAGE_CAP} images.`
                    : status === 'ready' || status === 'busy'
                      ? "This chat's agent doesn't take images."
                      : 'Images can be attached once the chat is ready.'
            } Not attached: ${files.join(', ')}.`
          )
        }
        onSubmit={({ text, files }) => {
          let attached: ChatImage[]
          try {
            attached = promptImages(files)
          } catch (error) {
            reportComposer(error instanceof Error ? error.message : String(error))
            throw error
          }
          // A rejection keeps the text and images in the box: they weren't sent.
          return send(text, attached)
        }}
      >
        <Attachments />
        <PromptInputBody>
          <PromptInputTextarea
            aria-label="Message"
            autoFocus
            placeholder="Ask about the workspace. @selection and @file refer to the editor."
            disabled={status === 'ended' || status === 'none'}
            {...commandMenu.textarea}
          />
        </PromptInputBody>
        <PromptInputFooter>
          {images ? <AttachButton /> : null}
          <ConfigPickers />
          <PromptInputSubmit
            aria-label={busy ? 'Stop (Esc)' : 'Send (Enter)'}
            title={busy ? 'Stop (Esc)' : 'Send (Enter)'}
            status={busy ? 'streaming' : 'ready'}
            onStop={stop}
            disabled={!busy && status !== 'ready'}
          />
        </PromptInputFooter>
      </PromptInput>
    </div>
  )
}

/** The panel itself takes the keys when its prompt box can't (no agent), so Toggle Chat can hide it. */
function focusPromptBox(panel: HTMLElement | null): void {
  const textarea = panel?.querySelector('textarea')
  if (textarea && !textarea.disabled) textarea.focus()
  else panel?.focus()
}

/** The chat's agent in the workspace, on the right: shown with Toggle Chat (Ctrl/Cmd+Shift+L), resized from its left edge. */
/** `hidden` keeps the conversation and its draft while hidden or while the Notifications panel takes the place. */
export function ChatPanel({ hidden }: { hidden: boolean }): React.JSX.Element {
  const width = useShellLayoutStore((state) => state.chatWidth)
  const setWidth = useShellLayoutStore((state) => state.setChatWidth)
  const fontFamily = useSettingsStore((state) => state.values['editor.fontFamily'])
  const newChatShortcut = useKeymapStore((state) => appShortcutLabel(state.shell, 'new-chat'))
  const newChatLabel = newChatShortcut === '' ? 'New Chat' : `New Chat (${newChatShortcut})`
  const {
    start,
    agent,
    status,
    items,
    error,
    focusRequest,
    requestNewChat,
    close,
    stop,
    generateMap,
    editMap
  } = useChatStore()
  const aside = useRef<HTMLElement>(null)
  const busy = status === 'busy'
  useLayoutEffect(() => {
    aside.current?.style.setProperty('--editor-font-family', cssFontFamily(fontFamily))
  }, [fontFamily])
  const focusComposer = (): void => focusPromptBox(aside.current)
  useEffect(() => {
    // Toggle Chat shows the panel in the same render, so its prompt box can take the keys.
    if (focusRequest > 0) focusPromptBox(aside.current)
  }, [focusRequest])
  const maxWidth = (): number =>
    Math.max(
      SIDE_PANEL_MIN_WIDTH,
      (aside.current?.parentElement?.clientWidth ?? 0) / 2 - SIDE_PANEL_HANDLE_WIDTH
    )
  return (
    <>
      {hidden ? null : (
        <PanelResizeHandle
          label="Resize Chat panel"
          size={width}
          renderedSize={() => aside.current?.getBoundingClientRect().width ?? width}
          minSize={SIDE_PANEL_MIN_WIDTH}
          maxSize={maxWidth}
          onSizeChange={(next) => setWidth(Math.min(next, maxWidth()))}
          panelSide="right"
        />
      )}
      <aside
        ref={aside}
        hidden={hidden}
        aria-label="Chat panel"
        data-own-keys
        data-chat-panel
        tabIndex={-1}
        onFocus={(event) => rememberFocusBeforeChat(event.relatedTarget)}
        style={{ width, maxWidth: `calc(50% - ${SIDE_PANEL_HANDLE_WIDTH}px)` }}
        className="flex min-w-0 flex-col overflow-hidden rounded-island bg-island outline-none"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !busy) return
          event.preventDefault()
          stop()
        }}
      >
        <div className="flex h-panel-header shrink-0 items-center gap-0.5 pr-2 pl-4">
          <h2 className="type-panel-title shrink-0">Chat</h2>
          <div className="flex min-w-0 flex-1">
            <FolderPicker />
          </div>
          <IconButton
            label="Generate Workspace Map"
            onClick={generateMap}
            disabled={status !== 'ready'}
          >
            <MapIcon className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Edit Workspace Map" onClick={editMap}>
            <FilePen className="size-4" aria-hidden />
          </IconButton>
          <IconButton label={newChatLabel} onClick={requestNewChat}>
            <Plus className="size-4.5" aria-hidden />
          </IconButton>
          <IconButton label="Close Chat" onClick={close}>
            <X className="size-4.5" aria-hidden />
          </IconButton>
        </div>
        <Conversation aria-label="Conversation" className="min-h-0">
          <ConversationContent className="gap-3 px-4 py-2">
            {items.length === 0 && status !== 'none' ? (
              <ConversationEmptyState
                title={
                  status === 'starting'
                    ? agent === null
                      ? 'Starting…'
                      : `Starting ${agent}…`
                    : `Ask ${agent ?? 'the agent'}`
                }
                description="About the projects in this workspace."
              />
            ) : null}
            {items.map((item, index) => (
              <Item key={item.id} item={item} live={busy && index === items.length - 1} />
            ))}
            {busy ? <Shimmer className="type-hint">Working…</Shimmer> : null}
          </ConversationContent>
          <ConversationScrollButton aria-label="Scroll to the latest" />
        </Conversation>
        {error === null ? null : (
          <p role="alert" className="type-hint shrink-0 px-4 pb-1 text-error">
            {error}
          </p>
        )}
        <Composer key={start} />
      </aside>
      <PendingChangeDialog focusComposer={focusComposer} />
    </>
  )
}
