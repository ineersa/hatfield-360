import { fileTreeRoots, treeRoots } from '@/components/files/file-tree-rows'
import { useFileTreeStore } from '@/state/file-tree-store'
import { startSlowTaskReports } from '@/lib/slow-task-reports'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { MailboxDialog } from '@/components/mailbox/MailboxDialog'
import { MemorySearchDialog } from '@/components/memory/MemorySearchDialog'
import { useMemorySearchShortcut } from '@/components/memory/use-memory-search-shortcut'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { useChatShortcut } from '@/components/chat/use-chat-shortcut'
import { UnsavedChangesDialog } from '@/components/editor/UnsavedChangesDialog'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { useAppFont } from '@/components/settings/use-app-font'
import { useColorThemes } from '@/components/settings/use-color-themes'
import { HunkTabs } from '@/components/git/HunkTabs'
import { LazyChangeDiff } from '@/components/git/LazyChangeDiff'
import { ReviewNoteDialog } from '@/components/editor/ReviewNoteDialog'
import { NotificationsPanel } from '@/components/notifications/NotificationsPanel'
import { Toaster } from '@/components/notifications/Toaster'
import { TerminalTabs } from '@/components/terminal/TerminalTabs'
import { TextContextMenu } from '@/components/text-menu/TextContextMenu'
import { SearchEverywhere } from '@/components/search/SearchEverywhere'
import { useFindInFiles } from '@/components/search/use-find-in-files'
import { useSearchEverywhere } from '@/components/search/use-search-everywhere'
import { useReopenClosedTab } from '@/components/editor/use-reopen-closed-tab'
import { useTerminalCommands } from '@/components/terminal/use-terminal-commands'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WelcomeScreen } from '@/components/workspace/WelcomeScreen'
import { useChatStore } from '@/state/chat-store'
import { connectFilesSession } from '@/state/files-session'
import { useEditorTabStore } from '@/state/editor-tab-store'
import { connectHunkOpen, useHunkTabStore } from '@/state/hunk-tab-store'
import { useKeymapStore } from '@/state/keymap-store'
import { useLanguageServerSettingsStore } from '@/state/language-server-settings-store'
import { useNotificationStore } from '@/state/notification-store'
import { useSettingsStore } from '@/state/settings-store'
import { SIDE_PANEL_MIN_WIDTH, useShellLayoutStore, useShownView } from '@/state/shell-layout-store'
import { useTerminalStore } from '@/state/terminal-store'
import { useWorktreeStore } from '@/state/worktree-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { ActivityBar } from './ActivityBar'
import { PanelOverlayContext } from './panel-overlay'
import { LazyEditorTabs, loadEditorTabs } from './LazyEditorTabs'
import { SHELL_VIEWS } from './shell-views'
import { useFeatureSwitches } from './use-feature-switches'
import { SIDE_PANEL_HANDLE_WIDTH, PanelResizeHandle } from './PanelResizeHandle'
import { StatusBar } from './StatusBar'
import { ToolWindowStripe } from './ToolWindowStripe'
import { useViewShortcuts } from './use-view-shortcuts'

/** Sliver of main area that stays visible however wide the side panel gets, as in JetBrains IDEs. */
const MAIN_AREA_MIN_WIDTH = 120

/** A view's button on the activity bar, where focus goes back when its panel shown over the main area hides. */
const viewButton = (view: string): HTMLElement | null =>
  document.querySelector(`nav[aria-label="Views"] button[data-view="${view}"]`)

export function AppShell(): React.JSX.Element {
  useMemorySearchShortcut()
  const activeView = useShownView()
  const panel = useShellLayoutStore((state) => state.panels[activeView])
  const setPanelWidth = useShellLayoutStore((state) => state.setPanelWidth)
  const hidePanel = useShellLayoutStore((state) => state.hidePanel)
  const aside = useRef<HTMLElement>(null)
  const panelArea = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLElement>(null)
  const connectWorkspace = useWorkspaceStore((state) => state.connect)
  const workspaceName = useWorkspaceStore((state) => state.workspace?.name)
  const workspaceEmpty = useWorkspaceStore((state) => state.workspace?.folders.length === 0)

  const connectWorktrees = useWorktreeStore((state) => state.connect)
  const connectSettings = useSettingsStore((state) => state.connect)
  const connectKeymap = useKeymapStore((state) => state.connect)
  const connectLanguageServerSettings = useLanguageServerSettingsStore((state) => state.connect)
  const settingsOpen = useShellLayoutStore((state) => state.settingsOpen)
  const openSettings = useShellLayoutStore((state) => state.openSettings)
  const connectLayout = useShellLayoutStore((state) => state.connect)
  const layoutLoaded = useShellLayoutStore((state) => state.loaded)
  const hasTerminals = useTerminalStore((state) => state.tabs.length > 0)
  const hasEditorTabs = useEditorTabStore((state) => state.tabs.length > 0)
  const hasHunkTabs = useHunkTabStore((state) => state.tabs.length > 0)
  const hasStartedHunkTabs = useHunkTabStore((state) => state.tabs.length > state.pending.size)
  const hunkMissing = useHunkTabStore((state) => state.missing)
  const changeDiff = useHunkTabStore((state) => state.changeDiff)
  const notificationsOpen = useNotificationStore((state) => state.panelOpen)
  const chatOpen = useChatStore((state) => state.open)
  const chatVisible = useChatStore((state) => state.visible)
  const view = SHELL_VIEWS.find((candidate) => candidate.id === activeView) ?? SHELL_VIEWS[0]
  if (!view) throw new Error('No shell views defined')
  const overlayBelow = view.panelOverlayBelow
  const sidePanelShown = !panel.collapsed && !settingsOpen

  // The room beside the side panel, measured only for a view whose panel can show over the main area.
  const [areaWidth, setAreaWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    // The area is there once the saved layout is.
    const area = layoutLoaded ? panelArea.current : null
    if (area === null || overlayBelow === undefined) {
      setAreaWidth(null)
      return undefined
    }
    setAreaWidth(area.clientWidth)
    const observer = new ResizeObserver(() => setAreaWidth(area.clientWidth))
    observer.observe(area)
    return () => observer.disconnect()
  }, [overlayBelow, layoutLoaded])
  // Only when even its narrowest width leaves too little; otherwise the panel narrows beside it, its
  // chosen width coming back when there is room.
  const overlay =
    overlayBelow !== undefined &&
    areaWidth !== null &&
    sidePanelShown &&
    areaWidth - SIDE_PANEL_HANDLE_WIDTH - SIDE_PANEL_MIN_WIDTH < overlayBelow

  // Showing over the main area, the panel takes focus when its button opened it or focus was in what
  // it covers; hiding, focus goes back to the view's button when it was in the panel.
  // Changing view or leaving Settings moves no focus.
  const before = useRef<{
    overlay: boolean
    view: string
    collapsed: boolean
    settings: boolean
  } | null>(null)
  useLayoutEffect(() => {
    const was = before.current
    before.current = { overlay, view: view.id, collapsed: panel.collapsed, settings: settingsOpen }
    if (
      was === null ||
      was.view !== view.id ||
      was.settings !== settingsOpen ||
      was.overlay === overlay
    )
      return
    const focused = document.activeElement
    const lost = focused === null || focused === document.body
    if (overlay) {
      if (was.collapsed || lost || main.current?.contains(focused)) aside.current?.focus()
    } else if (panel.collapsed && lost) viewButton(view.id)?.focus()
  }, [overlay, view.id, panel.collapsed, settingsOpen])

  // Escape hides it, from the panel or the shell around it, once whatever is open (a menu, a dialog,
  // a search being typed) has had the key; Chat and text typed elsewhere keep it.
  useEffect(() => {
    if (!overlay) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event
      if (event.key !== 'Escape' || event.defaultPrevented || !(target instanceof HTMLElement))
        return
      const inPanel = aside.current?.contains(target) === true
      const typing =
        target.isContentEditable ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement
      if (typing && !(inPanel && target instanceof HTMLInputElement && target.value === '')) return
      if (target.closest('[role="dialog"], [role="alertdialog"], [data-own-keys]') !== null) return
      event.preventDefault()
      hidePanel(view.id)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [overlay, hidePanel, view.id])

  useEffect(() => connectWorkspace(), [connectWorkspace])
  useEffect(() => connectWorktrees(), [connectWorktrees])
  useEffect(() => connectSettings(), [connectSettings])
  useEffect(() => connectKeymap(), [connectKeymap])
  useEffect(() => connectLanguageServerSettings(), [connectLanguageServerSettings])
  useEffect(() => connectLayout(), [connectLayout])
  useFeatureSwitches()
  useEffect(() => connectFilesSession(), [])
  // The tree's roots follow the workspace with the Files panel closed too: tab actions and links use them.
  const folders = useWorkspaceStore((state) => state.workspace?.folders)
  const projects = useWorktreeStore((state) => state.projects)
  const setTreeRoots = useFileTreeStore((state) => state.setRoots)
  useEffect(
    () => setTreeRoots(fileTreeRoots(treeRoots(folders ?? [], projects))),
    [folders, projects, setTreeRoots]
  )
  useEffect(() => connectHunkOpen(), [])
  useEffect(() => startSlowTaskReports(), [])
  useEffect(() => window.desktop.subscribeShowSettings(openSettings), [openSettings])
  useEffect(() => {
    // Loaded ahead of the first file; a failure shows when the editor does.
    if (activeView === 'files' || activeView === 'search') loadEditorTabs().catch(() => undefined)
  }, [activeView])
  useAppFont()
  useColorThemes()
  useTerminalCommands()
  useFindInFiles()
  useChatShortcut()
  useSearchEverywhere()
  useReopenClosedTab()
  useViewShortcuts()
  useEffect(() => {
    document.title = workspaceName ? `${workspaceName} — Hatfield 360` : 'Hatfield 360'
  }, [workspaceName])
  // Measured when the user resizes, so it always matches the current window. A view whose panel
  // can show over the main area keeps the room that needs, so resizing never flips it over.
  const maxWidth = (): number => {
    const container = aside.current?.parentElement?.clientWidth ?? 0
    return Math.max(
      SIDE_PANEL_MIN_WIDTH,
      container - SIDE_PANEL_HANDLE_WIDTH - (overlayBelow ?? MAIN_AREA_MIN_WIDTH)
    )
  }
  // A blank frame for the moment it takes to read the saved layout, instead of a default one that jumps.
  if (!layoutLoaded) return <div className="h-screen bg-frame" />
  // Terminal tabs stay mounted behind other views and Settings, so their shells keep running.
  const showTerminals = hasTerminals && !settingsOpen && view.id === 'agents'
  // Editor tabs stay mounted the same way, keeping unsaved edits, undo history and scroll positions;
  // they stay on screen when the workspace's last folder goes, so unsaved ones can still be saved.
  const showEditor = hasEditorTabs && !settingsOpen && (view.id === 'files' || view.id === 'search')
  // hunk tabs stay mounted the same way; a failed launch shows how to install hunk in their place.
  const inGitView = !settingsOpen && view.id === 'git'
  // A changed file's own diff covers them while it shows.
  const showChangeDiff = inGitView && changeDiff !== null
  const showHunkTabs = hasStartedHunkTabs && inGitView && !hunkMissing && !showChangeDiff

  return (
    <TooltipProvider>
      <MemorySearchDialog />
      <MailboxDialog />
      {/* Every place without a menu of its own gets the text items. */}
      <TextContextMenu>
        <div className="type-body flex h-screen flex-col bg-frame">
          <div className="flex min-h-0 flex-1 pt-island-gap">
            <ActivityBar />
            <div
              ref={panelArea}
              className="relative flex min-w-0 flex-1"
              // Keeps the side panel's minimum and a sliver of main area; the notifications panel gives way first.
              style={{
                minWidth:
                  (sidePanelShown ? SIDE_PANEL_MIN_WIDTH + SIDE_PANEL_HANDLE_WIDTH : 0) +
                  MAIN_AREA_MIN_WIDTH
              }}
            >
              {panel.collapsed ? null : (
                <>
                  <aside
                    aria-label={`${view.label} panel`}
                    ref={aside}
                    // Settings takes the panel's room too; the panel stays mounted to keep its state.
                    hidden={settingsOpen}
                    // CSS caps the panel when the window narrows; the chosen width returns when there is room.
                    style={{
                      width: panel.width,
                      minWidth: SIDE_PANEL_MIN_WIDTH,
                      // Beside it, a main area that would show under the panel keeps that room.
                      maxWidth: `calc(100% - ${SIDE_PANEL_HANDLE_WIDTH + (overlay ? MAIN_AREA_MIN_WIDTH : (overlayBelow ?? MAIN_AREA_MIN_WIDTH))}px)`
                    }}
                    tabIndex={overlay ? -1 : undefined}
                    className={cn(
                      'flex shrink-0 flex-col overflow-hidden rounded-island bg-island',
                      overlay &&
                        'absolute inset-y-0 left-0 z-20 shadow-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset'
                    )}
                  >
                    <PanelOverlayContext value={overlay ? () => hidePanel(view.id) : null}>
                      <view.Panel />
                    </PanelOverlayContext>
                  </aside>
                  {overlay ? (
                    // Covers the main area while the panel is over it; a click there hides the panel.
                    <div
                      aria-hidden
                      onClick={() => hidePanel(view.id)}
                      className="absolute inset-0 z-10 rounded-island bg-frame/70"
                    />
                  ) : settingsOpen ? null : (
                    <PanelResizeHandle
                      label={`Resize ${view.label} panel`}
                      size={panel.width}
                      renderedSize={() =>
                        aside.current?.getBoundingClientRect().width ?? panel.width
                      }
                      minSize={SIDE_PANEL_MIN_WIDTH}
                      maxSize={maxWidth}
                      onSizeChange={(next) => setPanelWidth(view.id, Math.min(next, maxWidth()))}
                    />
                  )}
                </>
              )}
              <main
                ref={main}
                inert={overlay}
                aria-label={settingsOpen ? 'Settings' : view.label}
                className="relative flex min-w-0 flex-1 rounded-island bg-island"
              >
                {hasTerminals ? <TerminalTabs hidden={!showTerminals} /> : null}
                <UnsavedChangesDialog />
                <ReviewNoteDialog />
                {hasEditorTabs ? <LazyEditorTabs hidden={!showEditor} /> : null}
                {hasHunkTabs ? (
                  // A starting hunk is laid out unseen, at its real size, until it runs.
                  <HunkTabs
                    placement={showHunkTabs ? 'shown' : inGitView ? 'offstage' : 'hidden'}
                  />
                ) : null}
                {showTerminals || showEditor || showHunkTabs ? null : changeDiff !== null &&
                  showChangeDiff ? (
                  <LazyChangeDiff view={changeDiff} />
                ) : settingsOpen ? (
                  <SettingsPage />
                ) : view.Main ? (
                  <view.Main />
                ) : workspaceEmpty ? (
                  <WelcomeScreen />
                ) : view.MainEmpty ? (
                  <view.MainEmpty />
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                    <view.Icon
                      className="size-empty-state-icon text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden
                    />
                    <p className="type-description max-w-sm">{view.mainPlaceholder}</p>
                  </div>
                )}
              </main>
            </div>
            {/* One tool window at a time: Notifications covers Chat, and hiding it, without ending it. */}
            {chatOpen ? <ChatPanel hidden={!chatVisible || notificationsOpen} /> : null}
            {notificationsOpen ? <NotificationsPanel /> : null}
            <ToolWindowStripe />
          </div>
          <StatusBar />
          <Toaster />
          <SearchEverywhere />
        </div>
      </TextContextMenu>
    </TooltipProvider>
  )
}
