import { AgentLaunchItem } from './AgentLaunchItem'
import { useEnabledAgentProviders } from '@/state/settings-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useWorktreeStore } from '@/state/worktree-store'
import { projectOf } from './NewSessionMenu'
import type { AgentProvider, SandboxKey } from '../../../../shared/agent-api'
import type { Terminal } from '@xterm/xterm'
import {
  Clipboard,
  Columns2,
  Copy,
  Eraser,
  Maximize2,
  Minimize2,
  Move,
  Rows2,
  SquareKanban,
  Unlink,
  X
} from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { terminalShortcutLabel } from '@/lib/keymap-match'
import { rendererPlatform } from '@/lib/shortcut-keys'
import { useKeymapStore } from '@/state/keymap-store'
import { usePinnedCloseStore } from '@/state/pinned-close'
import {
  linkOf,
  revealLinkedTask,
  unlinkTerminal,
  useTaskTerminalLinkStore
} from '@/state/task-terminal-link-store'
import { copyTerminalSelection, pasteIntoTerminal } from './terminal-clipboard'

const CLIPBOARD_KEYS =
  rendererPlatform === 'darwin' ? { copy: '⌘C', paste: '⌘V' } : { copy: 'Ctrl+C', paste: 'Ctrl+V' }

/**
 * Right-click on a tab's panes. The click has already made its pane the active one (panes take
 * focus on pointer down), so every item acts on the terminal under the mouse.
 */
export function TerminalContextMenu({
  activeTerminal,
  activeCwd,
  activeTerminalId,
  runCommand,
  launchSplit,
  canLaunch,
  rearrangePanes,
  canRearrange,
  zoomed,
  children
}: {
  activeCwd: () => string | null
  activeTerminal: () => Terminal | null
  /** The terminal (PTY) the active pane runs, once it has started. */
  activeTerminalId: () => string | null
  runCommand: (command: 'split-right' | 'split-down' | 'close-pane' | 'toggle-zoom') => void
  launchSplit: (provider: AgentProvider, sandbox?: SandboxKey) => void
  canLaunch: () => boolean
  rearrangePanes: () => void
  canRearrange: () => boolean
  /** Whether a pane fills the tab (Toggle Pane Zoom). */
  zoomed: () => boolean
  children: ReactNode
}): React.JSX.Element {
  const keymap = useKeymapStore((state) => state.shell)
  const [cwd, setCwd] = useState<string | null>(null)
  const [project, setProject] = useState<string | null>(null)
  const [launchable, setLaunchable] = useState(false)
  const providers = useEnabledAgentProviders()
  const [rearrangeable, setRearrangeable] = useState(false)
  const [isZoomed, setIsZoomed] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  // The pane's terminal when it is linked to a task; the task itself isn't named here.
  const [linked, setLinked] = useState<string | null>(null)
  const closeAfterMenu = useRef<(() => void) | null>(null)
  const withTerminal = (action: (terminal: Terminal) => void) => () => {
    const terminal = activeTerminal()
    if (terminal) action(terminal)
  }

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) {
          setHasSelection(activeTerminal()?.hasSelection() ?? false)
          setLaunchable(canLaunch())
          const folder = activeCwd()
          setCwd(folder)
          setProject(
            projectOf(
              folder,
              useWorkspaceStore.getState().workspace?.folders ?? [],
              useWorktreeStore.getState().projects
            )
          )
          setRearrangeable(canRearrange())
          setIsZoomed(zoomed())
          const terminalId = activeTerminalId()
          setLinked(
            linkOf(useTaskTerminalLinkStore.getState().links, terminalId) ? terminalId : null
          )
        }
        // Back to typing in the terminal once the closing menu has let go of focus, unless Close
        // Pane, run only then, is asking about a pinned session.
        else
          setTimeout(() => {
            const close = closeAfterMenu.current
            closeAfterMenu.current = null
            close?.()
            if (!usePinnedCloseStore.getState().pending) activeTerminal()?.focus()
          }, 0)
      }}
    >
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
        <ContextMenuItem disabled={!hasSelection} onSelect={withTerminal(copyTerminalSelection)}>
          <Copy aria-hidden />
          Copy
          <ContextMenuShortcut>{CLIPBOARD_KEYS.copy}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={withTerminal(pasteIntoTerminal)}>
          <Clipboard aria-hidden />
          Paste
          <ContextMenuShortcut>{CLIPBOARD_KEYS.paste}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => runCommand('split-right')}>
          <Columns2 aria-hidden />
          Split Right
          <ContextMenuShortcut>{terminalShortcutLabel(keymap, 'split-right')}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => runCommand('split-down')}>
          <Rows2 aria-hidden />
          Split Down
          <ContextMenuShortcut>{terminalShortcutLabel(keymap, 'split-down')}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem disabled={!rearrangeable} onSelect={rearrangePanes}>
          <Move aria-hidden />
          Rearrange Panes
        </ContextMenuItem>
        <ContextMenuItem disabled={!rearrangeable} onSelect={() => runCommand('toggle-zoom')}>
          {isZoomed ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          {isZoomed ? 'Unzoom Pane' : 'Zoom Pane'}
          <ContextMenuShortcut>{terminalShortcutLabel(keymap, 'toggle-zoom')}</ContextMenuShortcut>
        </ContextMenuItem>
        {providers.length > 0 && <ContextMenuSeparator />}
        {providers.map((provider) => (
          <AgentLaunchItem
            key={provider}
            provider={provider}
            project={project}
            cwd={cwd}
            disabled={!launchable}
            suffix=" in New Split"
            launch={(sandbox) => launchSplit(provider, sandbox)}
          />
        ))}
        {linked === null ? null : (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => revealLinkedTask(linked)}>
              <SquareKanban aria-hidden />
              Open Linked Task
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => unlinkTerminal(linked)}>
              <Unlink aria-hidden />
              Unlink Task
            </ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={withTerminal((terminal) => terminal.clear())}>
          <Eraser aria-hidden />
          Clear
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            closeAfterMenu.current = () => runCommand('close-pane')
          }}
        >
          <X aria-hidden />
          Close Pane
          <ContextMenuShortcut>{terminalShortcutLabel(keymap, 'close-pane')}</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
