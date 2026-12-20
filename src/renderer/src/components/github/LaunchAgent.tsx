import { Bot } from 'lucide-react'
import { AgentCheckoutItems, useAgentCheckouts } from '@/components/terminal/AgentCheckoutItems'
import { Button } from '@/components/ui/button'
import {
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { notify } from '@/state/notification-store'
import { useSettingsStore } from '@/state/settings-store'
import { viewAvailable } from '@/state/shell-layout-store'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import { useTerminalStore } from '@/state/terminal-store'
import type { GitHubAccount } from '../../../../shared/github-attention-api'
import type { GitHubCheckout, GitHubLaunchSource } from '../../../../shared/github-launch-api'

type LaunchProps = {
  account: GitHubAccount
  /** `owner/repo` on the account's host: a checkout of it is where the agent can start. */
  repository: string
  source: GitHubLaunchSource
}

/**
 * Starts the agent chosen in a new tab. Main takes the item as listed first: opening the tab leaves
 * the GitHub view, which forgets some of what it lists.
 */
async function startAgent(
  request: Parameters<typeof window.desktop.prepareGitHubLaunch>[0]
): Promise<void> {
  const launch = await window.desktop.prepareGitHubLaunch(request).catch(() => null)
  const { loaded, values } = useSettingsStore.getState()
  // GitHub turned off or another workspace opened meanwhile: nothing starts, and nothing needs saying.
  if (
    !viewAvailable('github', loaded, values) ||
    request.generation !== currentTerminalGeneration()
  )
    return
  if (launch === null) {
    notify({
      severity: 'warning',
      title: 'It is no longer listed for the signed-in GitHub account',
      body: 'Refresh the GitHub view and launch the agent again.'
    })
    return
  }
  const { provider, cwd } = request
  useTerminalStore.getState().openTerminal(cwd, { provider, target: { github: launch } })
}

/** The checkouts of the repository to start an agent in; main writes its prompt from the source. */
function useLaunchChoices(
  { account, repository, source }: LaunchProps,
  dropdown: boolean
): { read: (open: boolean) => void; items: React.JSX.Element } {
  const { checkouts, read } = useAgentCheckouts<GitHubCheckout>(() =>
    window.desktop.githubCheckouts(account.host, repository)
  )
  return {
    read: (open) => {
      if (open) read()
    },
    items: (
      <AgentCheckoutItems
        dropdown={dropdown}
        checkouts={checkouts}
        reading="Finding its checkouts…"
        none={`No checkout of ${repository} in this workspace`}
        note={({ branch, remote }) =>
          [branch, remote === 'origin' ? null : `through its ${remote} remote`]
            .filter((part) => part !== null)
            .join(' · ') || null
        }
        launch={(provider, { project, cwd }, generation, sandbox) =>
          void startAgent({
            account,
            source,
            provider,
            generation,
            project,
            cwd,
            ...(sandbox && { sandbox })
          })
        }
      />
    )
  }
}

/** Launch agent… as a button, with its choices in a menu. */
export function LaunchAgentButton({
  size,
  variant,
  className,
  ...props
}: LaunchProps &
  Pick<React.ComponentProps<typeof Button>, 'size' | 'variant' | 'className'>): React.JSX.Element {
  const { read, items } = useLaunchChoices(props, true)
  return (
    <DropdownMenu onOpenChange={read}>
      <DropdownMenuTrigger asChild>
        <Button size={size} variant={variant} className={className}>
          <Bot aria-hidden />
          Launch agent…
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-80">
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Launch agent… within a row's ⋯ menu (`dropdown`) or right-click menu. */
export function LaunchAgentSubmenu({
  dropdown = false,
  ...props
}: LaunchProps & { dropdown?: boolean }): React.JSX.Element {
  const { read, items } = useLaunchChoices(props, dropdown)
  const Sub = dropdown ? DropdownMenuSub : ContextMenuSub
  const Trigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger
  return (
    <Sub onOpenChange={read}>
      <Trigger>
        <Bot aria-hidden />
        Launch agent…
      </Trigger>
      {dropdown ? (
        <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) max-w-80 overflow-y-auto">
          {items}
        </DropdownMenuSubContent>
      ) : (
        <ContextMenuSubContent>{items}</ContextMenuSubContent>
      )}
    </Sub>
  )
}
