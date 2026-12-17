import { Settings } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { appShortcutLabel } from '@/lib/keymap-match'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { useKeymapStore } from '@/state/keymap-store'
import { useSettingsStore } from '@/state/settings-store'
import { useShellLayoutStore, useShownView, viewAvailable } from '@/state/shell-layout-store'
import { useTerminalStore } from '@/state/terminal-store'
import { waitingAgents } from '@/state/waiting-agents'
import { SHELL_VIEWS } from './shell-views'
import type { AppCommand } from '../../../../shared/keymap'
import type { ShellViewId } from '../../../../shared/shell-layout-api'

const VIEW_COMMANDS: Partial<Record<ShellViewId, AppCommand>> = {
  agents: 'show-agents',
  files: 'show-files',
  git: 'show-git'
}

export function ActivityBar(): React.JSX.Element {
  const activeView = useShownView()
  const settingsLoaded = useSettingsStore((state) => state.loaded)
  const settings = useSettingsStore((state) => state.values)
  const panels = useShellLayoutStore((state) => state.panels)
  const activateView = useShellLayoutStore((state) => state.activateView)
  const settingsOpen = useShellLayoutStore((state) => state.settingsOpen)
  const openSettings = useShellLayoutStore((state) => state.openSettings)
  const closeSettings = useShellLayoutStore((state) => state.closeSettings)
  const keymap = useKeymapStore((state) => state.shell)
  const sessions = useAgentSessionStore((state) => state.sessions)
  const muted = useTerminalStore((state) => state.muted)
  const waiting = waitingAgents(sessions, muted).length

  return (
    <nav
      aria-label="Views"
      className="flex w-activity-bar shrink-0 flex-col items-center gap-1.5 pt-0.5 pb-1.5"
    >
      {SHELL_VIEWS.filter((view) => viewAvailable(view.id, settingsLoaded, settings)).map(
        (view) => {
          const active = view.id === activeView && !settingsOpen
          const open = active && !panels[view.id].collapsed
          const command = VIEW_COMMANDS[view.id]
          const shortcut = command ? appShortcutLabel(keymap, command) : ''
          // The Agents view lists its waiting agents itself; elsewhere its button carries a dot.
          const attention = view.id === 'agents' && !active && waiting > 0
          return (
            <Tooltip key={view.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={view.label}
                  data-view={view.id}
                  aria-pressed={active}
                  aria-expanded={active ? open : undefined}
                  aria-description={
                    attention
                      ? `${waiting} ${waiting === 1 ? 'agent needs' : 'agents need'} input`
                      : undefined
                  }
                  onClick={() => activateView(view.id)}
                  className={cn(
                    'relative flex size-activity-button items-center justify-center rounded-button text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    active && 'text-foreground',
                    open &&
                      'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground'
                  )}
                >
                  <view.Icon className="size-5.5" strokeWidth={1.75} aria-hidden />
                  {attention ? (
                    <span
                      aria-hidden
                      data-testid="agents-attention"
                      className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-2 ring-frame"
                    />
                  ) : null}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <span className="type-tooltip-title">{view.label}</span>
                <span className="text-tooltip-muted-foreground"> · {view.description}</span>
                {shortcut === '' ? null : (
                  <span className="text-tooltip-muted-foreground"> {shortcut}</span>
                )}
              </TooltipContent>
            </Tooltip>
          )
        }
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Settings"
            aria-pressed={settingsOpen}
            onClick={settingsOpen ? closeSettings : openSettings}
            className={cn(
              'mt-auto flex size-activity-button items-center justify-center rounded-button text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              settingsOpen &&
                'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground'
            )}
          >
            <Settings className="size-5.5" strokeWidth={1.75} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">
          <span className="type-tooltip-title">Settings</span>
        </TooltipContent>
      </Tooltip>
    </nav>
  )
}
