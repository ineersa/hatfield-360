import { AgentLaunchItem } from './AgentLaunchItem'
import { useEnabledAgentProviders } from '@/state/settings-store'
import { SquareTerminal } from 'lucide-react'
import { type ReactNode, useRef } from 'react'
import { focusActiveTerminal } from '@/components/terminal/use-terminal-commands'
import { ContextMenuContent, ContextMenuItem } from '@/components/ui/context-menu'
import { useTerminalStore } from '@/state/terminal-store'

/** A tree row's right-click menu: Open Terminal Here first, then the row's own items. */
export function OpenTerminalMenuContent({
  cwd,
  project,
  disabled,
  onCloseAutoFocus,
  children
}: {
  cwd: string
  project?: string
  disabled: boolean
  /** Runs as the menu closes, unless it opened a terminal; may keep focus from returning to the row. */
  onCloseAutoFocus?: (event: Event) => void
  children?: ReactNode
}): React.JSX.Element {
  const openTerminal = useTerminalStore((state) => state.openTerminal)
  const openedTerminal = useRef(false)
  const providers = useEnabledAgentProviders()
  return (
    <ContextMenuContent
      onCloseAutoFocus={(event) => {
        if (!openedTerminal.current) {
          onCloseAutoFocus?.(event)
          return
        }
        // The new terminal gets the keys, not the row the menu would return them to.
        event.preventDefault()
        openedTerminal.current = false
        setTimeout(focusActiveTerminal, 0)
      }}
    >
      <ContextMenuItem
        disabled={disabled}
        onSelect={() => {
          openedTerminal.current = true
          openTerminal(cwd)
        }}
      >
        <SquareTerminal aria-hidden />
        Open Terminal Here
      </ContextMenuItem>
      {project === undefined
        ? null
        : providers.map((provider) => (
            <AgentLaunchItem
              key={provider}
              provider={provider}
              project={project}
              cwd={cwd}
              disabled={disabled}
              launch={(sandbox) => {
                openedTerminal.current = true
                openTerminal(cwd, {
                  provider,
                  target: { project, cwd },
                  ...(sandbox && { sandbox })
                })
              }}
            />
          ))}
      {children}
    </ContextMenuContent>
  )
}
