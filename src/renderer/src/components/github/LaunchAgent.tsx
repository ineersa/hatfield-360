import { useState } from 'react'
import { ArrowUpRight, Bot, Link2, Unlink } from 'lucide-react'
import { AgentCheckoutItems, useAgentCheckouts } from '@/components/terminal/AgentCheckoutItems'
import {
  liveTerminalChoices,
  stateText,
  TerminalState,
  type TerminalPlace,
  useTerminalPlaces
} from '@/components/terminal/LiveTerminals'
import { isTerminalLive, selectTerminal } from '@/components/terminal/terminal-tab-controllers'
import { Button } from '@/components/ui/button'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import {
  beginGitHubLaunch,
  linkGitHubTerminal,
  unlinkGitHubTerminal,
  useGitHubTerminalLinkStore
} from '@/state/github-terminal-link-store'
import {
  accountConfirmed,
  type GitHubSubject,
  type GitHubTarget,
  sameTarget
} from '@/state/github-terminal-links'
import { notify } from '@/state/notification-store'
import { useSettingsStore } from '@/state/settings-store'
import { viewAvailable } from '@/state/shell-layout-store'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import { useTerminalStore } from '@/state/terminal-store'
import type { GitHubAccount } from '../../../../shared/github-attention-api'
import type { GitHubCheckout, GitHubLaunchSource } from '../../../../shared/github-launch-api'

type LaunchProps = {
  /**
   * Whether Launch agent and Link terminal are offered for it now. A terminal linked before stays
   * reachable either way: the alerts it fixed are gone, or the issue closed, while it runs.
   */
  launchable?: boolean
  account: GitHubAccount
  /** `owner/repo` on the account's host: a checkout of it is where the agent can start. */
  repository: string
  subject: GitHubSubject
}

const sourceOf = (subject: GitHubSubject): GitHubLaunchSource =>
  subject.kind === 'security' ? { security: subject.repository } : { item: subject.key }

/**
 * Starts the agent chosen in a new tab, whose terminal is linked to the target once it starts.
 * Main takes the item as listed first: opening the tab leaves the GitHub view, which forgets some
 * of what it lists.
 */
async function startAgent(
  target: GitHubTarget,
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
  beginGitHubLaunch(target, launch, request.generation)
  useTerminalStore.getState().openTerminal(cwd, { provider, target: { github: launch } })
}

/** The checkouts of the repository to start an agent in; main writes its prompt from the source. */
function useLaunchChoices(
  { account, repository, subject }: LaunchProps,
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
          void startAgent(
            { account, subject },
            {
              account,
              source: sourceOf(subject),
              provider,
              generation,
              project,
              cwd,
              ...(sandbox && { sandbox })
            }
          )
        }
      />
    )
  }
}

/** Whether the target has a link to show: its account confirmed now, in this workspace. */
function useLinked(target: GitHubTarget): boolean {
  const links = useGitHubTerminalLinkStore((state) => state.links)
  const view = useGitHubAttentionStore((state) => state.view)
  const generation = currentTerminalGeneration()
  return (
    accountConfirmed(view, target.account) &&
    links.some((link) => link.generation === generation && sameTarget(link, target))
  )
}

/** The live terminals linked to the target, in the order they were linked. */
function useLinkedTerminals(target: GitHubTarget): TerminalPlace[] {
  const links = useGitHubTerminalLinkStore((state) => state.links)
  const { placeOf } = useTerminalPlaces()
  const generation = currentTerminalGeneration()
  return links.flatMap((link) =>
    link.generation === generation && sameTarget(link, target)
      ? (placeOf(link.terminalId) ?? [])
      : []
  )
}

function openLinked(target: GitHubTarget, terminalId: string): void {
  if (isTerminalLive(terminalId) && selectTerminal(terminalId)) return
  unlinkGitHubTerminal(target, terminalId)
  notify({ severity: 'warning', title: 'Terminal is no longer available' })
}

/** The menu parts of a dropdown (a button's or ⋯) or of a right-click menu. */
const partsOf = (dropdown: boolean) =>
  dropdown
    ? {
        Item: DropdownMenuItem,
        Separator: DropdownMenuSeparator,
        Sub: DropdownMenuSub,
        SubTrigger: DropdownMenuSubTrigger,
        SubContent: DropdownMenuSubContent
      }
    : {
        Item: ContextMenuItem,
        Separator: ContextMenuSeparator,
        Sub: ContextMenuSub,
        SubTrigger: ContextMenuSubTrigger,
        SubContent: ContextMenuSubContent
      }

const SUB_CONTENT =
  'max-h-(--radix-dropdown-menu-content-available-height) max-w-80 overflow-y-auto'

/** One menu item per terminal: its agent's state over its tab and pane. */
function TerminalItems({
  terminals,
  verb,
  dropdown,
  choose
}: {
  terminals: TerminalPlace[]
  verb: string
  dropdown: boolean
  choose: (terminal: TerminalPlace) => void
}): React.JSX.Element {
  const { Item } = partsOf(dropdown)
  return (
    <>
      {terminals.map((terminal) => (
        <Item
          key={terminal.terminalId}
          aria-label={`${verb}: ${stateText(terminal)}, ${terminal.place}`}
          onSelect={() => choose(terminal)}
        >
          <span className="flex min-w-0 flex-col">
            <TerminalState terminal={terminal} />
            <span className="type-hint truncate">{terminal.place}</span>
          </span>
        </Item>
      ))}
    </>
  )
}

/** Link terminal…'s choices, as they are when it opens: the live terminals not linked here yet. */
function LinkTerminalChoices({
  target,
  dropdown
}: {
  target: GitHubTarget
  dropdown: boolean
}): React.JSX.Element {
  const links = useGitHubTerminalLinkStore((state) => state.links)
  const { order, placeOf } = useTerminalPlaces()
  const [choices] = useState(() =>
    liveTerminalChoices(order, placeOf, (terminalId) =>
      links.some((link) => link.terminalId === terminalId && sameTarget(link, target))
    )
  )
  const { Item } = partsOf(dropdown)
  if (choices.length === 0) return <Item disabled>No other open terminal</Item>
  return (
    <TerminalItems
      terminals={choices}
      verb="Link terminal"
      dropdown={dropdown}
      choose={(terminal) => {
        const result = linkGitHubTerminal(target, terminal.terminalId)
        if (result === 'gone')
          notify({ severity: 'warning', title: 'Terminal is no longer available' })
        else if (result === 'unconfirmed')
          notify({
            severity: 'warning',
            title: 'The GitHub account is no longer confirmed',
            body: 'Refresh the GitHub view, then link the terminal again.'
          })
      }}
    />
  )
}

function LinkTerminalSub({
  target,
  dropdown
}: {
  target: GitHubTarget
  dropdown: boolean
}): React.JSX.Element | null {
  const view = useGitHubAttentionStore((state) => state.view)
  if (!accountConfirmed(view, target.account)) return null
  const { Sub, SubTrigger, SubContent } = partsOf(dropdown)
  return (
    <Sub>
      <SubTrigger>
        <Link2 aria-hidden />
        Link terminal…
      </SubTrigger>
      <SubContent className={SUB_CONTENT}>
        <LinkTerminalChoices target={target} dropdown={dropdown} />
      </SubContent>
    </Sub>
  )
}

/**
 * Open linked terminal (`open`) and Unlink terminal in a menu: one item each for a single linked
 * terminal, a submenu each for several.
 */
function LinkedTerminalItems({
  target,
  dropdown,
  open
}: {
  target: GitHubTarget
  dropdown: boolean
  open: boolean
}): React.JSX.Element | null {
  const linked = useLinkedTerminals(target)
  const { Item, Sub, SubTrigger, SubContent } = partsOf(dropdown)
  const [only] = linked
  if (only === undefined) return null
  const action = (
    verb: string,
    Icon: typeof Unlink,
    choose: (terminal: TerminalPlace) => void
  ): React.JSX.Element =>
    linked.length === 1 ? (
      <Item aria-label={`${verb}: ${stateText(only)}, ${only.place}`} onSelect={() => choose(only)}>
        <Icon aria-hidden />
        {verb}
      </Item>
    ) : (
      <Sub>
        <SubTrigger>
          <Icon aria-hidden />
          {verb}
        </SubTrigger>
        <SubContent className={SUB_CONTENT}>
          <TerminalItems terminals={linked} verb={verb} dropdown={dropdown} choose={choose} />
        </SubContent>
      </Sub>
    )
  return (
    <>
      {open
        ? action('Open linked terminal', ArrowUpRight, (terminal) =>
            openLinked(target, terminal.terminalId)
          )
        : null}
      {action('Unlink terminal', Unlink, (terminal) =>
        unlinkGitHubTerminal(target, terminal.terminalId)
      )}
    </>
  )
}

/** Open linked terminal as a button: straight there for one, a choice among several. */
function OpenLinkedButton({
  target,
  size
}: {
  target: GitHubTarget
  size: React.ComponentProps<typeof Button>['size']
}): React.JSX.Element | null {
  const linked = useLinkedTerminals(target)
  const [only] = linked
  if (only === undefined) return null
  if (linked.length === 1)
    return (
      <Button
        size={size}
        variant="outline"
        aria-label={`Open linked terminal: ${stateText(only)}, ${only.place}`}
        title={`${only.name} · ${only.place}`}
        onClick={() => openLinked(target, only.terminalId)}
      >
        <ArrowUpRight aria-hidden />
        Open linked terminal
      </Button>
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size={size} variant="outline">
          <ArrowUpRight aria-hidden />
          Open linked terminal
          <span className="tabular-nums">({linked.length})</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-80">
        <TerminalItems
          terminals={linked}
          verb="Open linked terminal"
          dropdown
          choose={(terminal) => openLinked(target, terminal.terminalId)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Unlink terminal as a button, where Launch agent's menu isn't offered: one, or a choice among several. */
function UnlinkButton({
  target,
  size
}: {
  target: GitHubTarget
  size: React.ComponentProps<typeof Button>['size']
}): React.JSX.Element | null {
  const linked = useLinkedTerminals(target)
  const [only] = linked
  if (only === undefined) return null
  if (linked.length === 1)
    return (
      <Button
        size={size}
        variant="ghost"
        aria-label={`Unlink terminal: ${stateText(only)}, ${only.place}`}
        title="Unlink terminal"
        onClick={() => unlinkGitHubTerminal(target, only.terminalId)}
      >
        <Unlink aria-hidden />
      </Button>
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size={size} variant="ghost" aria-label="Unlink terminal" title="Unlink terminal">
          <Unlink aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-80">
        <TerminalItems
          terminals={linked}
          verb="Unlink terminal"
          dropdown
          choose={(terminal) => unlinkGitHubTerminal(target, terminal.terminalId)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Launch agent… as a button, with its choices, Link terminal… and Unlink terminal in a menu, and
 * Open linked terminal beside it while a live terminal is linked. Not launchable, only the linked
 * terminal's Open and Unlink show, if any.
 */
export function LaunchAgentButton({
  size,
  variant,
  className,
  launchable = true,
  ...props
}: LaunchProps &
  Pick<
    React.ComponentProps<typeof Button>,
    'size' | 'variant' | 'className'
  >): React.JSX.Element | null {
  const { read, items } = useLaunchChoices(props, true)
  const target = { account: props.account, subject: props.subject }
  const linked = useLinked(target)
  if (!launchable)
    return linked ? (
      <div className={cn('flex flex-wrap items-center gap-1', className)}>
        <OpenLinkedButton target={target} size={size} />
        <UnlinkButton target={target} size={size} />
      </div>
    ) : null
  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)}>
      {linked ? <OpenLinkedButton target={target} size={size} /> : null}
      <DropdownMenu onOpenChange={read}>
        <DropdownMenuTrigger asChild>
          <Button size={size} variant={variant}>
            <Bot aria-hidden />
            Launch agent…
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-80">
          {items}
          <DropdownMenuSeparator />
          <LinkTerminalSub target={target} dropdown />
          {linked ? <LinkedTerminalItems target={target} dropdown open={false} /> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** Launch agent…, Link terminal… and the linked terminal's actions in a row's ⋯ (`dropdown`) or right-click menu. */
export function LaunchAgentSubmenu({
  dropdown = false,
  launchable = true,
  ...props
}: LaunchProps & { dropdown?: boolean }): React.JSX.Element | null {
  const { read, items } = useLaunchChoices(props, dropdown)
  const target = { account: props.account, subject: props.subject }
  const linked = useLinked(target)
  const { Sub, SubTrigger, SubContent } = partsOf(dropdown)
  if (!launchable)
    return linked ? <LinkedTerminalItems target={target} dropdown={dropdown} open /> : null
  return (
    <>
      <Sub onOpenChange={read}>
        <SubTrigger>
          <Bot aria-hidden />
          Launch agent…
        </SubTrigger>
        <SubContent className={dropdown ? SUB_CONTENT : undefined}>{items}</SubContent>
      </Sub>
      <LinkTerminalSub target={target} dropdown={dropdown} />
      {linked ? <LinkedTerminalItems target={target} dropdown={dropdown} open /> : null}
    </>
  )
}
