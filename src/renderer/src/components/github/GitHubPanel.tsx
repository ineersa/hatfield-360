import {
  ChevronDown,
  ChevronRight,
  EllipsisVertical,
  EyeOff,
  FolderGit2,
  Inbox,
  LayoutList,
  RefreshCw,
  Settings2
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { HidePanelButton } from '@/components/shell/HidePanelButton'
import { PanelHeaderButton } from '@/components/shell/PanelHeaderButton'
import { usePanelOverlayDismiss } from '@/components/shell/panel-overlay'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import {
  attentionRefresh,
  type GitHubDestination,
  showsAuthored,
  showsOrdinaryQueue,
  useAttentionView,
  useGitHubAttentionStore
} from '@/state/github-attention-store'
import { refreshAttention } from '@/state/dependabot-store'
import { useRepositoryHealthStore } from '@/state/repository-health-store'
import { openHiddenFromAttention } from './HiddenFromAttentionDialog'
import {
  countOf,
  hiddenRepositoryId,
  inWorkspace,
  listedRepositories,
  listedRepository,
  mergedCounts,
  needsYouByRepository,
  type QueueScope,
  repositoryIdentity,
  repositoryIdOf,
  sameScope,
  scopeCount
} from '../../../../shared/github-attention'
import type { AttentionSource } from '../../../../shared/github-attention-api'
import {
  failingByRepository,
  overviewAccounts,
  overviewRows
} from '../../../../shared/repository-overview'
import { issuesState, trackedIn } from '../../../../shared/tracked-repositories'

/** What a destination's badges count. */
type CountUnit = 'need you' | 'failing'

/** A repository row's menu on Attention: why it is listed, Hide from Attention, Manage repositories. */
type RepositoryMenu = {
  reasons: string[]
  /** Null while it can't be hidden: read before ids were kept, or two repositories under its name. */
  hide: (() => void) | null
  /** What hiding does, or why it can't be done now and what to do. */
  hint: string
  manage: () => void
}

/** Why `owner/repo` is on the account's Attention, in words, from the account's own listing. */
function listedBecause(
  source: AttentionSource,
  repository: string,
  workspace: readonly string[]
): string[] {
  const listed = listedRepository(source, repository)
  const yours = listed?.owned === true || listed?.tracked === true
  return [
    listed?.owned === true ? 'You own it' : null,
    listed?.tracked === true ? 'You track it' : null,
    listed?.pullRequests === true ? 'Your open pull requests' : null,
    listed?.issues === true ? 'Incoming issues read' : null,
    // Listed only for the user's own pull requests: what is read of it is not widened.
    !yours && listed !== undefined ? 'Not tracked' : null,
    inWorkspace(`${source.account.host}/${repository}`, workspace) ? 'In this workspace' : null
  ].filter((reason) => reason !== null)
}

/** The same actions on ⋯ and a right-click. */
function menuActions(
  menu: RepositoryMenu,
  pending: boolean
): {
  label: string
  Icon: typeof EyeOff
  run: () => void
  disabled: boolean
}[] {
  return [
    {
      label: 'Hide from Attention',
      Icon: EyeOff,
      run: () => menu.hide?.(),
      disabled: pending || menu.hide === null
    },
    { label: 'Manage repositories…', Icon: Settings2, run: menu.manage, disabled: false }
  ]
}

const HIDE_HINT =
  'A hidden repository stays out of Attention after new activity, until restored. Hiding changes nothing in what is tracked; Security and Repositories show it as before.'

/** Why `owner/repo` can't be hidden now, and what to do; null when it can. */
function hideBlocked(source: AttentionSource, repository: string, hidden: boolean): string | null {
  if (source.visibility.status !== 'ready')
    return 'The saved list of ignored and hidden can’t be read, so nothing can be hidden.'
  if (hidden) return 'Hidden from Attention: Show in Attention restores it.'
  const ids = [...(listedRepository(source, repository)?.ids ?? [])]
  if (ids.filter((id) => id !== null).length > 1)
    return 'GitHub listed two repositories under this name, one since renamed: Refresh, then hide it.'
  if (ids.length !== 1 || ids[0] === null)
    return 'Read before this version of the app: Refresh, then hide it.'
  return null
}

function ScopeRow({
  scope,
  label,
  count,
  unit,
  icon,
  title,
  menu
}: {
  scope: QueueScope
  label: string
  count: number
  unit: CountUnit
  icon: ReactNode
  /** The full name, when the label may be cut short. */
  title?: string
  menu?: RepositoryMenu | undefined
}): React.JSX.Element {
  const pending = useGitHubAttentionStore((state) => state.pending)
  const current = useGitHubAttentionStore((state) => state.scope)
  const setScope = useGitHubAttentionStore((state) => state.setScope)
  const dismiss = usePanelOverlayDismiss()
  const active = sameScope(current, scope)
  const row = (
    <button
      type="button"
      aria-pressed={active}
      aria-description={count > 0 ? `${count} ${unit}` : undefined}
      title={title}
      onClick={() => {
        setScope(scope)
        dismiss?.()
      }}
      className={cn(
        'flex h-tree-row w-full min-w-0 items-center gap-2 rounded-component px-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        active ? 'bg-selection-inactive text-foreground' : 'hover:bg-hover'
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count > 0 ? (
        <span
          aria-hidden
          className={cn('type-hint', unit === 'failing' ? 'text-error' : 'text-foreground')}
        >
          {count}
        </span>
      ) : null}
    </button>
  )
  if (menu === undefined) return <li>{row}</li>
  const actions = menuActions(menu, pending)
  const why =
    menu.reasons.length === 0
      ? 'Listed for an item read before'
      : `Listed: ${menu.reasons.join(', ')}`
  return (
    <li className="flex items-center">
      <ContextMenu>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent>
          <p className="type-hint max-w-64 px-2 py-1.5">{why}</p>
          <ContextMenuSeparator />
          {actions.map(({ label: action, Icon, run, disabled }) => (
            <ContextMenuItem key={action} disabled={disabled} onSelect={run}>
              <Icon aria-hidden />
              {action}
            </ContextMenuItem>
          ))}
          <p className="type-hint max-w-64 px-2 py-1.5">{menu.hint}</p>
        </ContextMenuContent>
      </ContextMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`More actions for ${title ?? label}`}
            className="shrink-0"
          >
            <EllipsisVertical aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel className="type-hint max-w-64">{why}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {actions.map(({ label: action, Icon, run, disabled }) => (
            <DropdownMenuItem key={action} disabled={disabled} onSelect={run}>
              <Icon aria-hidden />
              {action}
            </DropdownMenuItem>
          ))}
          <DropdownMenuLabel className="type-hint max-w-64">{menu.hint}</DropdownMenuLabel>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

function DestinationRow({
  destination,
  label,
  count,
  countLabel,
  icon
}: {
  destination: GitHubDestination
  label: string
  count: number
  countLabel: CountUnit
  icon: ReactNode
}): React.JSX.Element {
  const current = useGitHubAttentionStore((state) => state.destination)
  const managing = useGitHubAttentionStore((state) => state.managing)
  const setDestination = useGitHubAttentionStore((state) => state.setDestination)
  const dismiss = usePanelOverlayDismiss()
  const active = current === destination && !managing
  return (
    <li>
      <button
        type="button"
        aria-pressed={active}
        aria-description={count > 0 ? `${count} ${countLabel}` : undefined}
        onClick={() => {
          setDestination(destination)
          dismiss?.()
        }}
        className={cn(
          'flex h-tree-row w-full min-w-0 items-center gap-2 rounded-component px-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          active ? 'bg-selection-inactive text-foreground' : 'hover:bg-hover'
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count > 0 ? (
          <span
            aria-hidden
            className={cn('type-hint', countLabel === 'failing' ? 'text-error' : 'text-foreground')}
          >
            {count}
          </span>
        ) : null}
      </button>
    </li>
  )
}

/**
 * The GitHub side panel: which part of the destination shows (every contribution, the workspace's
 * repositories, or one repository), counting what needs the user on Attention and failing
 * repositories on Repositories. Repositories with nothing counted list only when browsing.
 */
export function GitHubPanel(): React.JSX.Element {
  const view = useGitHubAttentionStore((state) => state.view)
  const now = useGitHubAttentionStore((state) => state.now)
  const refreshing = useGitHubAttentionStore((state) => state.refreshing)
  const destination = useGitHubAttentionStore((state) => state.destination)
  const health = useRepositoryHealthStore((state) => state.view)
  const refreshAll = useRepositoryHealthStore((state) => state.refreshAll)
  const healthRefreshing = useRepositoryHealthStore((state) => state.refreshing)
  const managing = useGitHubAttentionStore((state) => state.managing)
  const setManaging = useGitHubAttentionStore((state) => state.setManaging)
  const dismiss = usePanelOverlayDismiss()
  const destinations = useRef<HTMLUListElement>(null)
  const [browsing, setBrowsing] = useState(false)
  const nav = useRef<HTMLElement>(null)
  const [refocus, setRefocus] = useState(0)
  useEffect(() => {
    if (refocus === 0 || !showsOrdinaryQueue(useGitHubAttentionStore.getState())) return
    const at = document.activeElement
    const lost = at === null || at === document.body || !at.isConnected
    if (!lost && nav.current?.contains(at) !== true) return
    nav.current?.querySelector<HTMLElement>('ul[data-scopes] [aria-pressed="true"]')?.focus()
  }, [refocus])
  useAttentionView()
  const healthSources = health?.status === 'ready' ? health.sources : []
  // On Repositories, only the accounts this opening's read confirms: none until it answers, so
  // nothing of an account gh no longer signs in as shows in a name, count or source.
  const sources =
    view?.status !== 'ready'
      ? []
      : destination === 'repositories'
        ? overviewAccounts(view.sources, healthSources).shown
        : view.sources
  const workspace = view?.status === 'ready' ? view.workspaceRepositories : []
  // Counted once per account: each Repositories row is one account's, Attention's are all of them.
  const accountCounts = new Map(
    sources.map((source) => [source.account, needsYouByRepository([source], now)] as const)
  )
  const merged = mergedCounts([...accountCounts.values()])
  const total = scopeCount(merged, { kind: 'all' }, workspace)
  const scope = useGitHubAttentionStore((state) => state.scope)
  // Created by me reads every repository the account can see: none of them is listed here.
  const authoredShows = useGitHubAttentionStore(showsAuthored)
  const ordinaryShows = useGitHubAttentionStore(showsOrdinaryQueue)
  // On Attention, Refresh is the header's own: Created by me's while it shows.
  const attentionBusy = useGitHubAttentionStore((state) => attentionRefresh(state).busy)
  const attentionTip = useGitHubAttentionStore((state) => attentionRefresh(state).tip)
  // A repository picked on Repositories stays the scope on Attention, listed even with nothing to
  // count; one picked under Created by me isn't, as it may be one only that lists.
  const scoped =
    scope.kind === 'repository' &&
    !authoredShows &&
    !merged.has(repositoryIdentity(scope.repository))
      ? [{ repository: scope.repository, count: 0 }]
      : []
  const queued = [...merged.values(), ...scoped]
    .toSorted((a, b) => b.count - a.count || a.repository.localeCompare(b.repository))
    .map(({ repository }) => repository)
  const multipleHosts = new Set(sources.map((source) => source.account.host)).size > 1
  // Health is counted only as read for this opening: never from another account or session.
  const overview = destination === 'repositories' ? overviewRows(sources, healthSources, now) : []
  const failingCounts = failingByRepository(overview)
  // Counted as shown: in the scope picked.
  const failing = scopeCount(failingCounts, scope, workspace)
  const repositoriesShown = destination === 'repositories'
  const counts = repositoriesShown ? failingCounts : merged
  const unit: CountUnit = repositoriesShown ? 'failing' : 'need you'
  /** Hides `host/owner/repo` from Attention for the account gh confirms on its host. */
  const repositoryMenu = (repository: string): RepositoryMenu | undefined => {
    // Only beside the ordinary queue, where its answer, Undo and Restore show.
    if (!ordinaryShows) return undefined
    const host = repository.slice(0, repository.indexOf('/'))
    const name = repository.slice(host.length + 1)
    const source = sources.find((each) => each.account.host === host)
    if (source === undefined) return undefined
    const { account } = source
    const listed = repositoryIdOf(source, name)
    // Already hidden (picked as the scope): the queue offers Show in Attention.
    const hidden = hiddenRepositoryId(source, name) !== null
    const blocked = hideBlocked(source, name, hidden)
    return {
      reasons: [
        ...listedBecause(source, name, workspace),
        ...(hidden ? ['Hidden from Attention'] : [])
      ],
      hint: blocked ?? HIDE_HINT,
      // Manage repositories for this account, its name searched; the side panel's overlay closes.
      manage: () => {
        setManaging(true, { account, repository: listed?.repository ?? name })
        dismiss?.()
      },
      hide:
        listed === null || blocked !== null
          ? null
          : () => {
              void useGitHubAttentionStore
                .getState()
                .changeVisibility(
                  { account, change: 'hide', repository: listed.repository, id: listed.id },
                  {
                    title: listed.repository,
                    done: 'Hidden from Attention',
                    undo: { account, change: 'show', id: listed.id },
                    focusAfter: null,
                    report: 'queue'
                  }
                )
                .then((done) => {
                  const store = useGitHubAttentionStore.getState()
                  // Gone elsewhere meanwhile (Security, Created by me, Repositories, Manage): its
                  // scope and focus are left as they are.
                  if (!done || !showsOrdinaryQueue(store)) return
                  // Hiding the scope still shown returns to every contribution; one picked since stays.
                  if (sameScope(store.scope, { kind: 'repository', repository }))
                    store.setScope({ kind: 'all' })
                  // Once that renders, focus goes to the scope shown, unless it went elsewhere meanwhile.
                  setRefocus((tick) => tick + 1)
                })
            }
    }
  }
  const label = (repository: string): string =>
    // The host only tells repositories apart when there is more than one.
    multipleHosts ? repository : repository.slice(repository.indexOf('/') + 1)
  const yours = overview.filter((row) => row.role !== 'contribution').map((row) => row.key)
  // A repository the account owns or pins lists there, even where another account contributes.
  const contributing = overview
    .filter((row) => row.role === 'contribution' && !inWorkspace(row.key, yours))
    .map((row) => row.key)
  const candidates = repositoriesShown ? overview.map((row) => row.key) : queued
  const every = (repositories: readonly string[]): string[] =>
    listedRepositories(repositories, counts, scope, true).listed
  const { listed, picked } = listedRepositories(candidates, counts, scope, browsing)
  const browsable = every(candidates).length
  const groups = [
    // Picked with nothing counted: listed apart, not under a heading that would count it.
    { title: 'Selected', repositories: picked === null ? [] : [picked] },
    ...(!browsing
      ? [{ title: repositoriesShown ? 'Failing checks' : 'Needs you', repositories: listed }]
      : repositoriesShown
        ? [
            { title: 'Your repositories', repositories: every(yours) },
            { title: 'Contributing to', repositories: every(contributing) }
          ]
        : [{ title: 'Repositories', repositories: listed }])
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-panel-header shrink-0 items-center gap-1 pt-1 pr-2 pl-3">
        <h2 className="type-panel-title min-w-0 flex-1 truncate">GitHub</h2>
        <PanelHeaderButton
          label="Refresh"
          tip={
            destination === 'repositories'
              ? 'Read your pull requests and incoming issues from GitHub again'
              : attentionTip
          }
          busy={
            destination === 'attention' && authoredShows
              ? attentionBusy
              : refreshing || healthRefreshing
          }
          onClick={() => void (destination === 'repositories' ? refreshAll() : refreshAttention())}
        >
          <RefreshCw className="size-4.5" strokeWidth={1.75} aria-hidden />
        </PanelHeaderButton>
        <HidePanelButton view="github" />
      </div>
      <nav
        ref={nav}
        aria-label="Attention scope"
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        <ul ref={destinations} aria-label="GitHub destinations" className="pt-1">
          <DestinationRow
            destination="attention"
            label="Attention"
            count={total}
            countLabel="need you"
            icon={<Inbox className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
          />
          <DestinationRow
            destination="repositories"
            label="Repositories"
            count={failing}
            countLabel="failing"
            icon={<LayoutList className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
          />
        </ul>
        <h3 className="type-group-label px-2 pt-3 pb-1">
          {repositoriesShown ? 'Scope · failing checks' : 'Scope · needs attention'}
        </h3>
        <ul data-scopes>
          <ScopeRow
            scope={{ kind: 'all' }}
            label={authoredShows ? 'All repositories' : 'All tracked'}
            count={scopeCount(counts, { kind: 'all' }, workspace)}
            unit={unit}
            icon={<Inbox className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
          />
          <ScopeRow
            scope={{ kind: 'workspace' }}
            label="Current workspace"
            count={scopeCount(counts, { kind: 'workspace' }, workspace)}
            unit={unit}
            icon={<FolderGit2 className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
          />
        </ul>
        {browsable > 0 ? (
          <button
            type="button"
            aria-expanded={browsing}
            onClick={() => setBrowsing(!browsing)}
            className="mt-1 flex h-tree-row w-full min-w-0 items-center gap-2 rounded-component px-2 text-left type-hint hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {browsing ? (
              <ChevronDown className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronRight className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate">
              {`Browse all ${browsable} ${browsable === 1 ? 'repository' : 'repositories'}`}
            </span>
          </button>
        ) : null}
        {groups.map(({ title, repositories }) =>
          repositories.length === 0 ? null : (
            <div key={title}>
              <h3 className="type-group-label px-2 pt-3 pb-1">{title}</h3>
              <ul data-scopes>
                {repositories.map((repository) => (
                  <ScopeRow
                    key={repositoryIdentity(repository)}
                    scope={{ kind: 'repository', repository }}
                    label={label(repository)}
                    title={repository}
                    menu={repositoryMenu(repository)}
                    count={countOf(counts, repository)}
                    unit={unit}
                    icon={
                      <span
                        aria-hidden
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          inWorkspace(repository, workspace) ? 'bg-link' : 'bg-separator'
                        )}
                      />
                    }
                  />
                ))}
              </ul>
            </div>
          )
        )}
      </nav>
      <div className="flex shrink-0 flex-col gap-1 border-t border-separator px-2 py-2">
        <Button
          data-manage-repositories
          size="sm"
          variant="ghost"
          aria-pressed={managing}
          className={cn('justify-start', managing && 'bg-selection-inactive')}
          onClick={() => {
            setManaging(true)
            dismiss?.()
          }}
        >
          <Settings2 aria-hidden />
          Manage repositories
        </Button>
        {ordinaryShows ? (
          <Button
            size="sm"
            variant="ghost"
            className="justify-start"
            onClick={openHiddenFromAttention}
          >
            <EyeOff aria-hidden />
            Ignored and hidden…
          </Button>
        ) : null}
        <ul className="type-hint px-2">
          {sources.map((source) => {
            const tracked = trackedIn(source.incoming)
            // Only those known to have issues on: not archived or issues-off ones, nor one not read yet.
            const issuesOn = tracked.filter(
              ({ repository }) => issuesState(source.incoming, repository) === 'on'
            ).length
            return (
              <li key={`${source.account.host} ${source.account.login}`} className="break-words">
                {source.account.login} · {source.account.host}
                {` · ${tracked.length} tracked · ${issuesOn} with issues on`}
                {/* Pull requests and issues are read, and fail, apart. */}
                {source.syncedAt === null
                  ? ' · pull requests not read yet'
                  : ` · pull requests synced ${agoText(Date.parse(source.syncedAt), now)}`}
                {source.incoming.syncedAt === null
                  ? ' · issues not read yet'
                  : ` · issues synced ${agoText(Date.parse(source.incoming.syncedAt), now)}`}
                {source.incoming.problem === null ? '' : ' (latest read failed)'}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
