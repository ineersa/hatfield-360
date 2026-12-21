import { ChevronUp, FolderOpen, Plus } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RecentIcon } from '@/components/workspace/WelcomeScreen'
import { appShortcutLabel } from '@/lib/keymap-match'
import { useKeymapStore } from '@/state/keymap-store'
import { useWorkspaceStore } from '@/state/workspace-store'
import type { RecentEntry } from '../../../../shared/workspace-api'

/** Where the keys were when the shortcut opened the menu; they go back there as it closes. */
let returnFocus: HTMLElement | null = null

/** Opens the Workspace Switcher from its shortcut, remembering what had the keys. */
export function openWorkspaceSwitcher(): void {
  const active = document.activeElement
  returnFocus = active instanceof HTMLElement && active !== document.body ? active : null
  useWorkspaceStore.getState().setSwitcherOpen(true)
}

function entryName(entry: RecentEntry): string {
  if (entry.missing) return `${entry.name} (missing)`
  return entry.current ? `${entry.name} (current)` : entry.name
}

/** The status bar's workspace name: a menu of recent workspaces, New Workspace and Open Workspace. */
export function WorkspaceSwitcher(): React.JSX.Element | null {
  const workspace = useWorkspaceStore((state) => state.workspace)
  const open = useWorkspaceStore((state) => state.switcherOpen)
  const setOpen = useWorkspaceStore((state) => state.setSwitcherOpen)
  const openRecent = useWorkspaceStore((state) => state.openRecent)
  const newWorkspace = useWorkspaceStore((state) => state.newWorkspace)
  const openWorkspaceFile = useWorkspaceStore((state) => state.openWorkspaceFile)
  const keymap = useKeymapStore((state) => state.shell)
  if (!workspace) return null
  // Recent folders join the open workspace rather than switch to another, so they stay in File → Open Recent.
  const workspaces = workspace.recent.filter((entry) => entry.kind !== 'folder')
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) returnFocus = null
        setOpen(next)
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Switch Workspace (${workspace.name})`}
              className="flex min-w-0 items-center gap-1 rounded-button px-1.5 py-1 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="truncate">{workspace.name}</span>
              <ChevronUp className="size-3 shrink-0" aria-hidden />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          Switch Workspace{' '}
          <span className="ml-1 text-tooltip-muted-foreground">
            {appShortcutLabel(keymap, 'switch-workspace')}
          </span>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        aria-label="Switch Workspace"
        className="max-w-96"
        onCloseAutoFocus={(event) => {
          const target = returnFocus
          returnFocus = null
          if (!target?.isConnected) return
          event.preventDefault()
          target.focus()
        }}
      >
        <DropdownMenuLabel className="type-group-label">Recent workspaces</DropdownMenuLabel>
        {workspaces.map((entry) => (
          <DropdownMenuItem
            key={`${entry.kind}:${entry.path}`}
            aria-label={entryName(entry)}
            disabled={entry.current || entry.missing}
            onSelect={() => void openRecent(entry)}
          >
            <RecentIcon entry={entry} />
            <span className="truncate">{entry.name}</span>
            {entry.current || entry.missing ? (
              <span className="type-hint ml-auto shrink-0 pl-3">
                {entry.current ? 'current' : 'missing'}
              </span>
            ) : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void newWorkspace()}>
          <Plus aria-hidden />
          New Workspace
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void openWorkspaceFile()}>
          <FolderOpen aria-hidden />
          Open Workspace…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
