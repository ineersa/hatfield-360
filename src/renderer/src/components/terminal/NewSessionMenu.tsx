import { SquareTerminal } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { AgentProviderIcon } from '@/components/icons/AgentProviderIcon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTerminalStore } from '@/state/terminal-store'
import { useEnabledAgentProviders } from '@/state/settings-store'
import { AGENT_PROVIDERS } from '../../../../shared/agent-api'
import { agentFolders } from '../../../../shared/project-repositories'
import type { WorkspaceFolder } from '../../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../../shared/worktree-api'
import { focusActiveTerminal } from './use-terminal-commands'

/** Where a new session starts: a plain shell in `cwd`, or an agent when the folder belongs to `project`. */
export type SessionTarget = { name: string; cwd: string | null; project: string | null }

/** The workspace project `cwd` is, or a repository or worktree of, as main checks it for a launch. */
export function projectOf(
  cwd: string | null,
  folders: readonly WorkspaceFolder[],
  projects: Readonly<Record<string, ProjectWorktrees>>
): string | null {
  if (cwd === null) return null
  const folder = folders.find(
    (each) =>
      each.kind === 'project' &&
      !each.missing &&
      (each.path === cwd || agentFolders(projects[each.path]).includes(cwd))
  )
  return folder?.path ?? null
}

function SessionItems({
  target,
  onOpen
}: {
  target: SessionTarget
  onOpen: () => void
}): React.JSX.Element {
  const openTerminal = useTerminalStore((state) => state.openTerminal)
  const providers = useEnabledAgentProviders()
  const { cwd, project } = target
  return (
    <>
      <DropdownMenuItem
        onSelect={() => {
          onOpen()
          openTerminal(cwd)
        }}
      >
        <SquareTerminal aria-hidden />
        Open Terminal
      </DropdownMenuItem>
      {providers.map((provider) => (
        <DropdownMenuItem
          key={provider}
          disabled={project === null || cwd === null}
          onSelect={() => {
            if (project === null || cwd === null) return
            onOpen()
            openTerminal(cwd, { provider, target: { project, cwd } })
          }}
        >
          <AgentProviderIcon provider={provider} className="size-4" />
          Launch {AGENT_PROVIDERS[provider]}
        </DropdownMenuItem>
      ))}
    </>
  )
}

/**
 * New Session: a plain terminal or a configured agent, in one target folder, or in a folder chosen
 * from a submenu when there are several. `targets` is read as the menu opens.
 */
export function NewSessionMenu({
  label,
  targets,
  disabled = false,
  children
}: {
  label: string
  targets: () => SessionTarget[]
  disabled?: boolean
  /** The trigger button. */
  children: ReactNode
}): React.JSX.Element {
  const [shown, setShown] = useState<SessionTarget[] | null>(null)
  const opened = useRef(false)
  const onOpen = (): void => {
    opened.current = true
  }
  const [only] = shown ?? []
  return (
    <DropdownMenu
      open={shown !== null}
      onOpenChange={(open) => setShown(open && !disabled ? targets() : null)}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild disabled={disabled}>
            {children}
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        aria-label={label}
        onCloseAutoFocus={(event) => {
          if (!opened.current) return
          // The new terminal gets the keys, not the button the menu would return them to.
          opened.current = false
          event.preventDefault()
          setTimeout(focusActiveTerminal, 0)
        }}
      >
        {shown?.length === 1 && only ? (
          <>
            <DropdownMenuLabel className="type-group-label truncate">
              In {only.name}
            </DropdownMenuLabel>
            <SessionItems target={only} onOpen={onOpen} />
          </>
        ) : (
          shown?.map((target) => (
            <DropdownMenuSub key={target.cwd ?? ''}>
              <DropdownMenuSubTrigger>{target.name}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent aria-label={target.name}>
                <SessionItems target={target} onOpen={onOpen} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
