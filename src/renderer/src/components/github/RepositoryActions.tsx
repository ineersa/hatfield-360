import {
  CirclePlay,
  ExternalLink,
  Inbox,
  MoreHorizontal,
  PanelTop,
  Settings2,
  ShieldAlert
} from 'lucide-react'
import { type ReactNode, useRef } from 'react'
import { useAfterMenu } from '@/components/tree/use-after-menu'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useDependabotStore } from '@/state/dependabot-store'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import type { RepositoryGroup } from '../../../../shared/dependabot-groups'
import { repositoryUrl } from '../../../../shared/repository-browser'
import type { OverviewRow } from '../../../../shared/repository-overview'

/**
 * A repository action that works now; nothing for lanes not built yet. `movesFocus`: it puts
 * focus elsewhere itself (another page or destination), so the menu doesn't return it.
 */
export type RepositoryAction = {
  label: string
  icon: ReactNode
  run: () => void
  movesFocus: boolean
}

export const openLink = (url: string): void =>
  void window.desktop.openWebLink(url).catch(() => console.error('Opening the link failed.'))

/**
 * Shows the repository's alerts on Attention, under Security, scoped to it and opened, focused;
 * with only snoozed ones, Security's list is focused, its snoozed packages listed below.
 */
export function showAlerts(row: OverviewRow, group: RepositoryGroup): void {
  const attention = useGitHubAttentionStore.getState()
  attention.setScope({ kind: 'repository', repository: row.key })
  // Security opens with its search empty, even from Security: the queue's own search is kept.
  attention.setSecurity()
  useDependabotStore.getState().showRepository(group.key.toLowerCase())
  attention.setDestination('attention')
  if (group.packages.length === 0) useGitHubAttentionStore.setState({ focus: { key: null } })
}

/**
 * Attention's queue scoped to the repository, never Security: its own filter and search as they
 * were, Security's search emptied as on leaving it, and focus on the queue once it shows.
 */
function showInAttention(row: OverviewRow): void {
  const attention = useGitHubAttentionStore.getState()
  attention.setScope({ kind: 'repository', repository: row.key })
  attention.setFilter(attention.filter)
  attention.setDestination('attention')
  useGitHubAttentionStore.setState({ focus: { key: null } })
}

/**
 * Manage repositories over this destination, for the row's account (one this listing verified)
 * with its name searched: tracking it, or stopping it after the usual confirmation. Back returns
 * focus to what opened it.
 */
function manageTracking(row: OverviewRow): void {
  useGitHubAttentionStore
    .getState()
    .setManaging(true, { account: row.account, repository: row.repository })
}

const ICON = 'size-4'

/**
 * What can be done with a row: open it in the main pane (`open`, unless it already shows), its
 * Actions runs there when they are read for it, Attention scoped to it, its alerts when it has
 * some, its tracking, and its page on GitHub when the names read are plain.
 */
export function repositoryActions(
  row: OverviewRow,
  security: RepositoryGroup | undefined,
  {
    open,
    showRuns
  }: {
    open: (() => void) | null
    /** Shows its Actions part: `movesFocus` when it opens the page; null when Actions shows. */
    showRuns: { run: () => void; movesFocus: boolean } | null
  }
): RepositoryAction[] {
  const url = repositoryUrl(row)
  const alerts =
    row.role !== 'contribution' &&
    !row.archived &&
    security !== undefined &&
    (security.packages.length > 0 || security.snoozedPackages.length > 0)
      ? security
      : null
  return [
    open === null
      ? null
      : {
          label: 'Open repository',
          icon: <PanelTop className={ICON} aria-hidden />,
          run: open,
          movesFocus: true
        },
    // Runs are read only for repositories whose default branch is: tracked, not archived.
    row.role === 'contribution' || row.archived || showRuns === null
      ? null
      : {
          label: 'Show Actions runs',
          icon: <CirclePlay className={ICON} aria-hidden />,
          ...showRuns
        },
    {
      label: 'Show in Attention',
      icon: <Inbox className={ICON} aria-hidden />,
      run: () => showInAttention(row),
      movesFocus: true
    },
    alerts === null
      ? null
      : {
          label: 'Show alerts in Attention',
          icon: <ShieldAlert className={ICON} aria-hidden />,
          run: () => showAlerts(row, alerts),
          movesFocus: true
        },
    {
      label: 'Manage tracking',
      icon: <Settings2 className={ICON} aria-hidden />,
      run: () => manageTracking(row),
      movesFocus: true
    },
    url === null
      ? null
      : {
          label: 'Open on GitHub',
          icon: <ExternalLink className={ICON} aria-hidden />,
          run: () => openLink(url),
          movesFocus: false
        }
  ].filter((each) => each !== null)
}

/** The row's actions behind a visible button; they run once the menu has closed. */
export function RepositoryActionsButton({
  repository,
  actions
}: {
  repository: string
  actions: readonly RepositoryAction[]
}): React.JSX.Element {
  const afterMenu = useAfterMenu()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${repository}`}>
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={afterMenu.onCloseAutoFocus}>
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.label}
            onSelect={() => (action.movesFocus ? afterMenu.choose(action.run) : action.run())}
          >
            {action.icon}
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Right-click, or the context menu key, on a row: its actions instead of the text menu. Closed
 * without one that moves focus (Escape, a click outside, Open on GitHub), focus goes back to the
 * row, unless it is already somewhere else.
 */
export function RepositoryContextMenu({
  actions,
  focusRow,
  children
}: {
  actions: readonly RepositoryAction[]
  focusRow: () => void
  children: ReactNode
}): React.JSX.Element {
  const afterMenu = useAfterMenu()
  const content = useRef<HTMLDivElement>(null)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent
        ref={content}
        onCloseAutoFocus={(event) => {
          afterMenu.onCloseAutoFocus(event)
          if (event.defaultPrevented) return
          event.preventDefault()
          const active = document.activeElement
          if (
            active === null ||
            active === document.body ||
            (content.current?.contains(active) ?? false)
          )
            focusRow()
        }}
      >
        {actions.map((action) => (
          <ContextMenuItem
            key={action.label}
            onSelect={() => (action.movesFocus ? afterMenu.choose(action.run) : action.run())}
          >
            {action.icon}
            {action.label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}
