import { CircleAlert, Code, Columns2, Crosshair, Eye, FileX, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ScrollingTabList } from '@/components/shell/ScrollingTabList'
import { keysTakenElsewhere } from '@/components/terminal/use-terminal-commands'
import { FileTreeIcon } from '@/components/icons/FileTreeIcon'
import { locateInTree } from '@/components/files/file-tree-rows'
import { TabContextMenu, type TabMenu } from '@/components/shell/TabContextMenu'
import { PathMenuItems } from '@/components/tree/PathMenuItems'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut
} from '@/components/ui/context-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/class-names'
import { appCommandForKey, appShortcutLabel } from '@/lib/keymap-match'
import { useKeymapStore } from '@/state/keymap-store'
import { useFileTreeStore } from '@/state/file-tree-store'
import { type EditorTab, nextMarkdownMode, useEditorTabStore } from '@/state/editor-tab-store'
import { CodeEditor } from './CodeEditor'
import { loadDocument, saveDocument } from './editor-documents'
import { fileName, type TabLabel, tabLabels } from './editor-tab-labels'
import { EDITOR_FILE_LIMITS } from '../../../../shared/editor-api'
import { isDependencyFile } from '../../../../shared/dependency-folders'
import type { MarkdownMode } from '../../../../shared/files-session-api'
import { ExternalChangeDialog } from './ExternalChangeDialog'
import { isMarkdown, MarkdownPreview } from './MarkdownPreview'

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function TabStatus({ tab }: { tab: EditorTab }): React.JSX.Element | null {
  if (tab.load.status === 'loading') {
    return <p className="type-description m-auto">Loading…</p>
  }
  if (tab.load.status === 'ready' && tab.load.file === 'binary') {
    return (
      <div
        role="status"
        className="m-auto flex max-w-md flex-col items-center gap-3 p-8 text-center"
      >
        <FileX
          className="size-empty-state-icon text-muted-foreground"
          strokeWidth={1.5}
          aria-hidden
        />
        <p className="type-description">
          {fileName(tab.path)} is a binary file ({fileSize(tab.load.size)}), not shown.
        </p>
      </div>
    )
  }
  if (tab.load.status === 'error') {
    return (
      <div
        role="alert"
        className="m-auto flex max-w-md flex-col items-center gap-3 p-8 text-center"
      >
        <CircleAlert className="size-empty-state-icon text-error" strokeWidth={1.5} aria-hidden />
        <p className="type-description">
          Couldn't open {fileName(tab.path)}: {tab.load.message}
        </p>
        <button
          type="button"
          onClick={() => void loadDocument(tab.path)}
          className="type-button flex h-control items-center rounded-button border border-button-border bg-button px-3.5 text-button-foreground hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          Retry
        </button>
      </div>
    )
  }
  return null
}

function Tab({
  tab,
  menu,
  label,
  active,
  dragging,
  onActivate,
  onClose,
  onDragStart,
  onDragOver,
  onDragEnd
}: {
  tab: EditorTab
  menu: TabMenu
  label: TabLabel
  active: boolean
  dragging: boolean
  onActivate: () => void
  onClose: () => void
  onDragStart: () => void
  onDragOver: () => boolean
  onDragEnd: () => void
}): React.JSX.Element {
  const keymap = useKeymapStore((state) => state.shell)
  const title = label.folder ? `${label.name} ${label.folder}` : label.name
  const state = [tab.dirty && 'unsaved', tab.deleted && 'deleted on disk'].filter(Boolean)
  return (
    <TabContextMenu id={tab.path} menu={menu}>
      <div
        draggable
        data-path={tab.path}
        data-dirty={tab.dirty || undefined}
        data-deleted={tab.deleted || undefined}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', tab.path)
          onDragStart()
        }}
        onDragOver={(event) => {
          if (onDragOver()) event.preventDefault()
        }}
        onDrop={(event) => event.preventDefault()}
        onDragEnd={onDragEnd}
        // Middle click closes, as in IDEs and browsers.
        onAuxClick={(event) => {
          if (event.button === 1) onClose()
        }}
        className={cn(
          'type-tab group flex max-w-60 min-w-0 shrink-0 items-stretch border-r border-separator select-none',
          active
            ? 'bg-island text-foreground'
            : 'text-muted-foreground hover:bg-tab-hover hover:text-foreground',
          dragging && 'opacity-50'
        )}
      >
        {/* The whole tab box selects it, not just its text. */}
        <button
          type="button"
          role="tab"
          aria-selected={active}
          aria-label={[title, ...state].join(', ')}
          // One tab stop for the strip: the arrow keys move between its tabs.
          tabIndex={active ? 0 : -1}
          title={tab.deleted ? `${tab.path} (deleted on disk)` : tab.path}
          onClick={onActivate}
          className="flex min-w-0 flex-1 items-center gap-2 pr-2 pl-3 outline-none focus-visible:underline"
        >
          <FileTreeIcon kind="file" name={label.name} className="size-4 shrink-0" />
          <span className={cn('truncate', tab.deleted && 'line-through')}>{label.name}</span>
          {label.folder ? <span className="type-hint truncate">{label.folder}</span> : null}
        </button>
        <button
          type="button"
          aria-label={`Close ${title}`}
          title={`Close (${appShortcutLabel(keymap, 'close-editor-tab')})`}
          tabIndex={active ? 0 : -1}
          onClick={onClose}
          className={cn(
            'group/close flex shrink-0 items-center pr-2 text-muted-foreground hover:text-foreground focus-visible:opacity-100',
            active || tab.dirty ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          )}
        >
          <span className="flex size-5 items-center justify-center rounded-button group-hover/close:bg-hover">
            {/* An unsaved tab shows a dot where its close button is, until the pointer is over it. */}
            {tab.dirty ? (
              <>
                <span
                  className="size-2 rounded-full bg-foreground group-focus-within:hidden group-hover:hidden"
                  aria-hidden
                />
                <X
                  className="hidden size-3.5 group-focus-within:block group-hover:block"
                  aria-hidden
                />
              </>
            ) : (
              <X className="size-3.5" aria-hidden />
            )}
          </span>
        </button>
      </div>
    </TabContextMenu>
  )
}

const MARKDOWN_MODES: {
  mode: MarkdownMode
  label: string
  title: string
  Icon: typeof Eye
}[] = [
  { mode: 'source', label: 'Source', title: 'Show only the Markdown source', Icon: Code },
  { mode: 'split', label: 'Split', title: 'Show the source beside its preview', Icon: Columns2 },
  { mode: 'preview', label: 'Preview', title: 'Show only the rendered Markdown', Icon: Eye }
]

/**
 * How the active Markdown tab shows its file. Split and Preview, pressed again, go back to the
 * source, as Toggle Markdown Preview's key steps through all three.
 */
function MarkdownModeSwitch({
  mode,
  onChange
}: {
  mode: MarkdownMode
  onChange: (mode: MarkdownMode) => void
}): React.JSX.Element {
  const keymap = useKeymapStore((state) => state.shell)
  const shortcut = appShortcutLabel(keymap, 'toggle-markdown-preview')
  return (
    <div role="group" aria-label="Markdown view" className="my-auto mr-1.5 ml-auto flex shrink-0">
      {MARKDOWN_MODES.map(({ mode: each, label, title, Icon }) => {
        const pressed = mode === each
        return (
          <button
            key={each}
            type="button"
            aria-pressed={pressed}
            aria-label={label}
            title={shortcut ? `${title} (${shortcut})` : title}
            onClick={() => onChange(pressed ? 'source' : each)}
            className={cn(
              'flex size-small-icon-button items-center justify-center rounded-button text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              pressed && 'bg-pressed text-foreground'
            )}
          >
            <Icon className="size-4" aria-hidden />
          </button>
        )
      })}
    </div>
  )
}

/**
 * A field has the keys (the file tree's rename box, the editor's Find): not the editor's text, whose
 * input Monaco keeps right in its overflow guard, nor the preview.
 */
function typingInField(): boolean {
  const element = document.activeElement
  if (!(element instanceof HTMLElement)) return false
  if (!element.isContentEditable && !element.matches('input, textarea')) return false
  return !element.parentElement?.matches('.monaco-editor .overflow-guard')
}

/** Show in Files, then the path items, for a tab's file. */
function TabFileItems({
  path,
  choose
}: {
  path: string
  choose: (action: () => void) => void
}): React.JSX.Element {
  const roots = useFileTreeStore((state) => state.roots)
  const select = useFileTreeStore((state) => state.select)
  const keymap = useKeymapStore((state) => state.shell)
  const inTree = locateInTree(roots, path) !== null
  return (
    <>
      <ContextMenuItem disabled={!inTree} onSelect={() => choose(() => select(path, true))}>
        <Crosshair aria-hidden />
        Select Opened File
        <ContextMenuShortcut>{appShortcutLabel(keymap, 'select-opened-file')}</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <PathMenuItems path={path} relative={inTree} />
    </>
  )
}

/** Editor tabs in the Files view: a tab strip over the active file's editor. */
export function EditorTabs({ hidden }: { hidden: boolean }): React.JSX.Element {
  const tabs = useEditorTabStore((state) => state.tabs)
  const activePath = useEditorTabStore((state) => state.activePath)
  const activate = useEditorTabStore((state) => state.activate)
  const move = useEditorTabStore((state) => state.move)
  const close = useEditorTabStore((state) => state.close)
  const setMarkdownMode = useEditorTabStore((state) => state.setMarkdownMode)
  const keymap = useKeymapStore((state) => state.shell)
  // Unsaved tabs waiting to be asked about, one at a time.
  const [closeQueue, setCloseQueue] = useState<string[]>([])
  const closing = closeQueue[0] ?? null
  const askedAbout = (): void => setCloseQueue((queue) => queue.slice(1))
  const [dragged, setDragged] = useState<string | null>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  const labels = useMemo(() => tabLabels(tabs.map((tab) => tab.path)), [tabs])
  const active = tabs.find((tab) => tab.path === activePath)
  const activeFile = active?.load.status === 'ready' ? active.load : null
  const showsText = activeFile !== null && activeFile.file !== 'binary'
  const canPreview = active !== undefined && showsText && isMarkdown(active.path)
  const markdownMode = canPreview ? active.markdownMode : 'source'
  const readOnlyPlace =
    activeFile?.outside === true
      ? 'outside the workspace'
      : active && isDependencyFile(active.path)
        ? 'in a dependency folder'
        : null

  useEffect(() => {
    for (const tab of tabs) if (tab.load.status === 'loading') void loadDocument(tab.path)
  }, [tabs])

  // File > Save; the editor handles the shortcut itself while it has the keys.
  useEffect(
    () =>
      window.desktop.subscribeSaveCommand(() => {
        const path = useEditorTabStore.getState().activePath
        if (!hidden && path) void saveDocument(path)
      }),
    [hidden]
  )

  // Closes saved tabs at once; asks about each unsaved one before closing it.
  const requestClose = useCallback(
    (paths: readonly string[]): void => {
      const asked: string[] = []
      for (const tab of useEditorTabStore.getState().tabs) {
        if (!paths.includes(tab.path)) continue
        if (tab.dirty) asked.push(tab.path)
        else close(tab.path)
      }
      if (asked.length > 0) setCloseQueue(asked)
    },
    [close]
  )

  // Close Tab and Select Next/Previous Tab, after the editor and other controls had the key.
  // Terminals share some of these keys; they act only while on screen, and never are with the editor.
  useEffect(() => {
    if (hidden) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      const command = appCommandForKey(event, useKeymapStore.getState().shell)
      const state = useEditorTabStore.getState()
      const index = state.tabs.findIndex((tab) => tab.path === state.activePath)
      const tab = state.tabs[index]
      if (!tab) return
      if (command === 'close-editor-tab') {
        requestClose([tab.path])
      } else if (command === 'toggle-markdown-preview') {
        const shown = tab.load.status === 'ready' && tab.load.file !== 'binary'
        if (!shown || !isMarkdown(tab.path) || keysTakenElsewhere() || typingInField()) return
        const mode = nextMarkdownMode(tab.markdownMode)
        state.setMarkdownMode(tab.path, mode)
        // The editor, shown again, takes the keys back from the page.
        if (mode !== 'preview') setFocusRequest((count) => count + 1)
      } else if (command === 'next-editor-tab' || command === 'previous-editor-tab') {
        const step = command === 'next-editor-tab' ? 1 : -1
        const next = state.tabs.at((index + step) % state.tabs.length)
        if (next) state.activate(next.path)
        setFocusRequest((count) => count + 1)
      } else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hidden, requestClose])
  const closingName = closing ? fileName(closing) : ''

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-island" hidden={hidden}>
      <div className="flex h-tab-bar shrink-0 items-stretch bg-frame shadow-[inset_0_-1px_0_var(--separator)]">
        <ScrollingTabList label="Editor tabs" selected={activePath}>
          {tabs.map((tab) => (
            <Tab
              key={tab.path}
              tab={tab}
              label={labels.get(tab.path) ?? { name: fileName(tab.path) }}
              active={tab.path === activePath}
              dragging={tab.path === dragged}
              onActivate={() => {
                activate(tab.path)
                setFocusRequest((count) => count + 1)
              }}
              menu={{
                tabs: tabs.map((each) => each.path),
                close: requestClose,
                closeShortcut: appShortcutLabel(keymap, 'close-editor-tab'),
                renderItems: (choose) => <TabFileItems path={tab.path} choose={choose} />
              }}
              onClose={() => requestClose([tab.path])}
              onDragStart={() => setDragged(tab.path)}
              onDragOver={() => {
                if (dragged === null) return false
                if (dragged !== tab.path) move(dragged, tab.path)
                return true
              }}
              onDragEnd={() => setDragged(null)}
            />
          ))}
        </ScrollingTabList>
        {canPreview ? (
          <MarkdownModeSwitch
            mode={markdownMode}
            onChange={(mode) => {
              setMarkdownMode(active.path, mode)
              if (mode !== 'preview') setFocusRequest((count) => count + 1)
            }}
          />
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col bg-island">
        {active ? <TabStatus tab={active} /> : null}
        {active && activeFile?.file === 'large' ? (
          <p
            role="status"
            className="type-description mx-2 mt-2 rounded-banner border border-warning-border bg-warning-background px-3 py-1.5"
          >
            {fileName(active.path)} is {fileSize(activeFile.size)}: only its first{' '}
            {fileSize(EDITOR_FILE_LIMITS.editable)} are shown, read-only.
          </p>
        ) : null}
        {active && activeFile?.file === 'text' && readOnlyPlace ? (
          <p
            role="status"
            className="type-description mx-2 mt-2 rounded-banner border border-warning-border bg-warning-background px-3 py-1.5"
          >
            Read-only: {fileName(active.path)} is {readOnlyPlace}.
          </p>
        ) : null}
        {/* The editor stays in the same place in every mode, so it keeps its model and scroll. */}
        <div className="flex min-h-0 flex-1" hidden={!active || !showsText}>
          {active ? (
            <CodeEditor
              path={active.path}
              ready={showsText}
              readOnly={
                activeFile?.file === 'large' ||
                activeFile?.outside === true ||
                isDependencyFile(active.path)
              }
              hidden={hidden || markdownMode === 'preview'}
              focusRequest={focusRequest}
            />
          ) : null}
          {active && markdownMode !== 'source' ? (
            <MarkdownPreview
              key={active.path}
              path={active.path}
              beside={markdownMode === 'split'}
            />
          ) : null}
        </div>
      </div>
      <ExternalChangeDialog hidden={hidden} />
      <AlertDialog
        open={closing !== null}
        onOpenChange={(open) => {
          // Cancel stops closing the rest too.
          if (!open) setCloseQueue([])
        }}
      >
        <AlertDialogContent key={closing}>
          <AlertDialogTitle>Save changes to {closingName}?</AlertDialogTitle>
          <AlertDialogDescription>
            Your changes will be lost if you close the tab without saving them.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogAction
              className="mr-auto"
              onClick={(event) => {
                // The dialog stays for the next unsaved tab, if any.
                event.preventDefault()
                if (closing) close(closing)
                askedAbout()
              }}
            >
              Don't Save
            </AlertDialogAction>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              primary
              autoFocus
              onClick={(event) => {
                event.preventDefault()
                const path = closing
                askedAbout()
                // Closed only once the file holds the tab's text: edits made while saving stay open.
                if (path) void saveDocument(path).then((saved) => saved && close(path))
              }}
            >
              Save
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
