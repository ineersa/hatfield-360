import {
  FileText,
  GitBranch,
  GitPullRequest,
  Archive,
  GitCompareArrows,
  History,
  RefreshCw,
  Send,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { HunkActionBar } from '@/components/git/HunkActionBar'
import { useHunkShortcuts } from '@/components/git/use-hunk-shortcuts'
import { Button } from '@/components/ui/button'
import { ScrollingTabList } from '@/components/shell/ScrollingTabList'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { StripTab } from '@/components/shell/StripTab'
import { startPaneProgram } from '@/components/terminal/pane-shell'
import {
  currentGpuAcceleration,
  currentTerminalOptions,
  useTerminalAppearance
} from '@/components/terminal/terminal-appearance'
import { bindClipboardKeys, bindProgramCopy } from '@/components/terminal/terminal-clipboard'
import { openTerminalLink } from '@/components/terminal/terminal-link'
import { TextContextMenu } from '@/components/text-menu/TextContextMenu'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import { mainErrorMessage } from '@/lib/main-error-message'
import { countedNoun } from '@/lib/counted-noun'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import {
  type HunkTab,
  hunkTerminalOf,
  requestedFileOf,
  type TabGitHub,
  takeQuietShow,
  useHunkTabStore
} from '@/state/hunk-tab-store'
import { notify } from '@/state/notification-store'
import type { HunkKind } from '../../../../shared/source-control-api'

const TAB_ICONS: Record<HunkKind, LucideIcon> = {
  review: GitCompareArrows,
  log: History,
  stash: Archive,
  branch: GitBranch,
  'pull-request': GitPullRequest
}

/**
 * One hunk in a single terminal pane, which starts it at the pane's size; mounted while its tab is
 * open, so hunk runs while hidden. Unmounting ends it, so a remount starts a fresh hunk.
 */
function HunkTabBody({
  tab,
  active,
  pending,
  shown
}: {
  tab: HunkTab
  active: boolean
  /** hunk hasn't started: laid out out of sight, at the size it will be shown at. */
  pending: boolean
  /** Active and on screen: no other view or Settings covers it. */
  shown: boolean
}): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const manager = useRef<PaneManager | null>(null)
  // Bumped by a key or click in hunk, which may move its selection: the bar reads it again.
  const [nudge, setNudge] = useState(0)
  const moved = () => setNudge((count) => count + 1)
  useTerminalAppearance(manager)

  useEffect(() => {
    const element = root.current
    if (!element) return undefined
    const tabs = useHunkTabStore.getState()
    const close = () => tabs.closeTab(tab.id)
    let program: { dispose: () => void } | null = null
    const panes = new PaneManager(
      element,
      {
        terminalOptions: currentTerminalOptions,
        gpuAcceleration: currentGpuAcceleration,
        onPaneCreated: (pane) => {
          // hunk quits on Ctrl+C, a key reached for to copy hunk's selection (its copy is `y`).
          bindClipboardKeys(pane.terminal, { interrupt: false })
          bindProgramCopy(pane.terminal)
          program = startPaneProgram(pane, {
            start: async (size) => {
              const file = requestedFileOf(tab.id)
              const launch = await window.desktop.launchHunk({
                kind: tab.kind,
                root: tab.root,
                ...(tab.target === null ? {} : { target: tab.target }),
                ...(file === undefined ? {} : { file }),
                ...size
              })
              if (launch.status === 'missing') {
                tabs.hunkMissing(tab.id)
                return null
              }
              tabs.attachTerminal(tab.id, launch.terminal.id)
              if (tab.kind === 'pull-request') void tabs.loadGitHub(tab.id)
              return { session: launch.terminal, size }
            },
            name: 'hunk',
            // q and Ctrl+C exit with 0; anything else is an error whose output stays readable.
            endsOnAnyExitCode: false,
            onEnded: close,
            onStarted: () => tabs.started(tab.id),
            onStartFailed: (error) => tabs.startFailed(tab.id, error)
          })
        },
        onPaneClosed: close,
        onLinkClick: openTerminalLink,
        closePaneTitle: 'Close'
      },
      () => undefined
    )
    manager.current = panes
    panes.createInitialPane()
    return () => {
      program?.dispose()
      panes.destroy()
      manager.current = null
    }
  }, [tab])

  // Showing the tab (chosen, or back from another view) gives hunk the keys, unless a file chosen
  // in the Commit panel showed it: the keys stay in the list.
  useEffect(() => {
    if (shown && !takeQuietShow(tab.id)) manager.current?.getActivePane()?.terminal.focus()
  }, [shown, tab.id])

  return (
    <div
      role="tabpanel"
      aria-label={tab.title}
      data-testid="hunk-tab-panel"
      className={cn(
        'flex min-h-0 flex-1 flex-col',
        pending && 'pointer-events-none invisible absolute inset-0'
      )}
      hidden={!active && !pending}
    >
      <HunkActionBar tab={tab} started={!pending} shown={shown} nudge={nudge}>
        {tab.kind === 'pull-request' && <PullRequestActions tab={tab} />}
      </HunkActionBar>
      <TextContextMenu renderItems={(_element, choose) => hunkMenuItems(tab, choose)}>
        {/* The panes' own root: the pane manager positions it, which would undo `absolute` above. */}
        <div
          ref={root}
          className="min-h-0 flex-1 rounded-b-island"
          onKeyUpCapture={moved}
          onMouseUpCapture={moved}
        />
      </TextContextMenu>
    </div>
  )
}

const openFailed = (reason: string): void =>
  void notify({ severity: 'error', title: 'Open in Editor', body: reason })

/** Opens the file selected in the tab's hunk in the editor, saying why when it can't. */
function openSelection(tab: HunkTab): void {
  const terminalId = hunkTerminalOf(tab.id)
  if (terminalId === undefined) return
  window.desktop
    .openHunkSelection(terminalId)
    .then((reason) => reason !== null && openFailed(reason))
    .catch((error: unknown) => openFailed(mainErrorMessage(error)))
}

/** The hunk pane's own right-click item; hunk's `o` opens the exact line under its marker. */
const hunkMenuItems = (tab: HunkTab, choose: (action: () => void) => void): React.JSX.Element => (
  <ContextMenuItem onSelect={() => choose(() => openSelection(tab))}>
    <FileText aria-hidden />
    Open in Editor
    <ContextMenuShortcut>O</ContextMenuShortcut>
  </ContextMenuItem>
)

/** What the pull request tab's hunk shows of GitHub. */
function gitHubSummary(comments: TabGitHub['comments'] | undefined): {
  text: string
  failed: boolean
} {
  if (comments === undefined || comments.status === 'loading')
    return { text: 'Loading GitHub comments…', failed: false }
  if (comments.status === 'failed')
    return { text: `Couldn't load GitHub comments: ${comments.message}`, failed: true }
  const shown =
    comments.threads + comments.conversation === 0
      ? 'No open GitHub comments'
      : `GitHub: ${[
          ...(comments.threads > 0 ? [countedNoun(comments.threads, 'thread')] : []),
          ...(comments.conversation > 0 ? [countedNoun(comments.conversation, 'PR comment')] : [])
        ].join(', ')}`
  const hidden =
    comments.notShown > 0 ? ` · ${comments.notShown} not shown (outdated or off the diff)` : ''
  return { text: shown + hidden, failed: false }
}

/** A pull request tab's part of the bar: its GitHub comments, reloading them, publishing notes. */
function PullRequestActions({ tab }: { tab: HunkTab }): React.JSX.Element {
  const gitHub = useHunkTabStore((state) => state.gitHub[tab.id])
  const [asking, setAsking] = useState<number | null>(null)
  const busy = gitHub === undefined || gitHub.publishing || gitHub.comments.status === 'loading'
  const { text, failed } = gitHubSummary(gitHub?.comments)
  const ask = async () => {
    const tabs = useHunkTabStore.getState()
    const count = await tabs.notesIn(tab.id)
    if (count === 0) void tabs.publishToGitHub(tab.id)
    else setAsking(count)
  }
  return (
    <>
      <span
        className={cn(
          'min-w-0 truncate type-hint',
          failed ? 'text-error' : 'text-muted-foreground'
        )}
        title={text}
      >
        {gitHub?.publishing ? 'Publishing to GitHub…' : text}
      </span>
      <Button
        variant="ghost"
        size="xs"
        disabled={busy}
        onClick={() => void useHunkTabStore.getState().loadGitHub(tab.id)}
      >
        <RefreshCw aria-hidden />
        Reload
      </Button>
      <Button variant="ghost" size="xs" disabled={busy} onClick={() => void ask()}>
        <Send aria-hidden />
        Publish to GitHub
      </Button>
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogTitle>
            Publish {countedNoun(asking ?? 0, 'note')} to #{tab.target}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            They're posted on GitHub as you: new notes as one review, replies in their threads. Once
            posted, they show as GitHub comments here.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              primary
              onClick={() => void useHunkTabStore.getState().publishToGitHub(tab.id)}
            >
              Publish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/**
 * hunk's tabs in the Git view: a tab strip over one terminal each. `offstage` lays them out unseen
 * behind the Git view's own page, so a first hunk starts at its real size before it is shown.
 */
export function HunkTabs({
  placement
}: {
  placement: 'shown' | 'offstage' | 'hidden'
}): React.JSX.Element {
  const tabs = useHunkTabStore((state) => state.tabs)
  const pending = useHunkTabStore((state) => state.pending)
  const activeTabId = useHunkTabStore((state) => state.activeTabId)
  const activateTab = useHunkTabStore((state) => state.activateTab)
  const requestClose = useHunkTabStore((state) => state.requestClose)
  const withNotes = useHunkTabStore((state) => state.withNotes)
  const settleNotes = useHunkTabStore((state) => state.settleNotes)
  const publishAndClose = useHunkTabStore((state) => state.publishAndClose)
  const shownIds = tabs.filter((tab) => !pending.has(tab.id)).map((tab) => tab.id)
  useHunkShortcuts(placement === 'shown' ? activeTabId : null)

  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 flex-col overflow-hidden rounded-island',
        placement === 'offstage' && 'pointer-events-none invisible absolute inset-0'
      )}
      hidden={placement === 'hidden'}
    >
      {/* The active tab covers the strip's bottom line, so it reads as one piece with its terminal. */}
      <div className="flex h-tab-bar shrink-0 items-stretch bg-frame shadow-[inset_0_-1px_0_var(--separator)]">
        <ScrollingTabList label="hunk" selected={activeTabId}>
          {tabs
            .filter((tab) => !pending.has(tab.id))
            .map((tab) => {
              const Icon = TAB_ICONS[tab.kind]
              return (
                <StripTab
                  key={tab.id}
                  id={tab.id}
                  menu={{
                    tabs: shownIds,
                    close: (ids) => void requestClose(ids)
                  }}
                  title={tab.title}
                  label={tab.title}
                  active={tab.id === activeTabId}
                  icon={<Icon className="size-4 shrink-0" aria-hidden />}
                  tip={tab.root}
                  onActivate={() => activateTab(tab.id)}
                  onClose={() => void requestClose([tab.id])}
                />
              )
            })}
        </ScrollingTabList>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {tabs.map((tab) => (
          <HunkTabBody
            key={`${tab.id}:${tab.run}`}
            tab={tab}
            active={tab.id === activeTabId}
            pending={pending.has(tab.id)}
            shown={tab.id === activeTabId && placement === 'shown'}
          />
        ))}
      </div>
      <AlertDialog
        open={withNotes !== null}
        onOpenChange={(open) => {
          if (!open) settleNotes(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            {(withNotes?.publish ?? null) !== null ? 'Publish or lose' : 'Close and lose'}{' '}
            {countedNoun(withNotes?.count ?? 0, 'note')}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {(withNotes?.publish ?? null) !== null
              ? 'Your notes in hunk aren’t on GitHub yet. Publish posts them to the pull request as you; closing ends hunk, and they’re lost.'
              : 'hunk keeps review notes only while it runs. Have an agent answer them, or copy what you need, before closing.'}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep Open</AlertDialogCancel>
            <AlertDialogAction onClick={() => settleNotes(true)}>Close Anyway</AlertDialogAction>
            {(withNotes?.publish ?? null) !== null && (
              <AlertDialogAction primary onClick={() => void publishAndClose()}>
                Publish and Close
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
