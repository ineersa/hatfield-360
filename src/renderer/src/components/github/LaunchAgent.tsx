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
import { useTerminalStore } from '@/state/terminal-store'
import type { GitHubAccount } from '../../../../shared/github-attention-api'
import type { GitHubCheckout, GitHubLaunchSource } from '../../../../shared/github-launch-api'

type LaunchProps = {
  account: GitHubAccount
  /** `owner/repo` on the account's host: a checkout of it is where the agent can start. */
  repository: string
  source: GitHubLaunchSource
}

/** The checkouts of the repository to start an agent in; main writes its prompt from the source. */
function useLaunchChoices(
  { account, repository, source }: LaunchProps,
  dropdown: boolean
): { read: (open: boolean) => void; items: React.JSX.Element } {
  const { checkouts, read } = useAgentCheckouts<GitHubCheckout>(() =>
    window.desktop.githubCheckouts({ account, repository, source })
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
          useTerminalStore.getState().openTerminal(cwd, {
            provider,
            target: { github: { account, source, generation, project, cwd } },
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
