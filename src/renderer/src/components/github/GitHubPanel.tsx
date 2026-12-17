import { FolderGit2, Inbox, LayoutList, RefreshCw } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { HidePanelButton } from '@/components/shell/HidePanelButton'
import { PanelHeaderButton } from '@/components/shell/PanelHeaderButton'
import { usePanelOverlayDismiss } from '@/components/shell/panel-overlay'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import {
  type GitHubDestination,
  useAttentionView,
  useGitHubAttentionStore
} from '@/state/github-attention-store'
import { refreshWithAlerts } from '@/state/dependabot-store'
import { useRepositoryHealthStore } from '@/state/repository-health-store'
import { ManageSourcesDialog } from './ManageSourcesDialog'
import {
  countOf,
  inWorkspace,
  mergedCounts,
  needsYouByRepository,
  type QueueScope,
  repositoryIdentity,
  sameScope
} from '../../../../shared/github-attention'
import {
  failingRows,
  inOverviewScope,
  overviewAccounts,
  overviewRows
} from '../../../../shared/repository-overview'

function ScopeRow({
  scope,
  label,
  count,
  icon
}: {
  scope: QueueScope
  label: string
  count: number
  icon: ReactNode
}): React.JSX.Element {
  const current = useGitHubAttentionStore((state) => state.scope)
  const setScope = useGitHubAttentionStore((state) => state.setScope)
  const dismiss = usePanelOverlayDismiss()
  const active = sameScope(current, scope)
  return (
    <li>
      <button
        type="button"
        aria-pressed={active}
        aria-description={count > 0 ? `${count} need you` : undefined}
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
          <span aria-hidden className="type-hint text-foreground">
            {count}
          </span>
        ) : null}
      </button>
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
  countLabel: string
  icon: ReactNode
}): React.JSX.Element {
  const current = useGitHubAttentionStore((state) => state.destination)
  const setDestination = useGitHubAttentionStore((state) => state.setDestination)
  const dismiss = usePanelOverlayDismiss()
  const active = current === destination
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
          <span aria-hidden className="type-hint text-foreground">
            {count}
          </span>
        ) : null}
      </button>
    </li>
  )
}

/**
 * The GitHub side panel: which part of the Attention queue shows (every contribution, the
 * workspace's repositories, or one repository), counting only what needs the user.
 */
export function GitHubPanel(): React.JSX.Element {
  const view = useGitHubAttentionStore((state) => state.view)
  const now = useGitHubAttentionStore((state) => state.now)
  const refreshing = useGitHubAttentionStore((state) => state.refreshing)
  const destination = useGitHubAttentionStore((state) => state.destination)
  const health = useRepositoryHealthStore((state) => state.view)
  const refreshAll = useRepositoryHealthStore((state) => state.refreshAll)
  const healthRefreshing = useRepositoryHealthStore((state) => state.refreshing)
  const [managing, setManaging] = useState(false)
  const manageButton = useRef<HTMLButtonElement>(null)
  const destinations = useRef<HTMLUListElement>(null)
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
  const counts = [...merged.values()]
  const total = counts.reduce((sum, { count }) => sum + count, 0)
  const workspaceCount = counts
    .filter(({ repository }) => inWorkspace(repository, workspace))
    .reduce((sum, { count }) => sum + count, 0)
  const scope = useGitHubAttentionStore((state) => state.scope)
  // A repository picked on Repositories stays the scope on Attention, listed even with nothing to count.
  const scoped =
    scope.kind === 'repository' && !merged.has(repositoryIdentity(scope.repository))
      ? [{ repository: scope.repository, count: 0 }]
      : []
  const repositories = [...counts, ...scoped].toSorted(
    (a, b) => b.count - a.count || a.repository.localeCompare(b.repository)
  )
  const multipleHosts = new Set(sources.map((source) => source.account.host)).size > 1
  // Health is counted only as read for this opening: never from another account or session.
  const overview = destination === 'repositories' ? overviewRows(sources, healthSources, now) : []
  // Counted as shown: in the scope picked.
  const failing = failingRows(
    overview.filter((row) => inOverviewScope(row, scope, workspace))
  ).length
  const label = (repository: string): string =>
    // The host only tells repositories apart when there is more than one.
    multipleHosts ? repository : repository.slice(repository.indexOf('/') + 1)
  const groups =
    destination === 'repositories'
      ? [
          {
            title: 'Your repositories',
            rows: overview.filter((row) => row.role !== 'contribution')
          },
          {
            title: 'Contributing to',
            rows: overview.filter((row) => row.role === 'contribution')
          }
        ]
      : []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-panel-header shrink-0 items-center gap-1 pt-1 pr-2 pl-3">
        <h2 className="type-panel-title min-w-0 flex-1 truncate">GitHub</h2>
        <PanelHeaderButton
          label="Refresh"
          tip="Read your pull requests and incoming issues from GitHub again"
          busy={refreshing || healthRefreshing}
          onClick={() => void (destination === 'repositories' ? refreshAll() : refreshWithAlerts())}
        >
          <RefreshCw className="size-4.5" strokeWidth={1.75} aria-hidden />
        </PanelHeaderButton>
        <HidePanelButton view="github" />
      </div>
      <nav aria-label="Attention scope" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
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
        <h3 className="type-group-label px-2 pt-3 pb-1">Scope</h3>
        <ul>
          <ScopeRow
            scope={{ kind: 'all' }}
            label="All tracked"
            count={total}
            icon={<Inbox className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
          />
          <ScopeRow
            scope={{ kind: 'workspace' }}
            label="Current workspace"
            count={workspaceCount}
            icon={<FolderGit2 className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
          />
        </ul>
        {groups.map(({ title, rows }) =>
          rows.length === 0 ? null : (
            <div key={title}>
              <h3 className="type-group-label px-2 pt-3 pb-1">{title}</h3>
              <ul>
                {rows.map((row) => (
                  <ScopeRow
                    key={row.key}
                    scope={{ kind: 'repository', repository: row.key }}
                    label={label(row.key)}
                    count={countOf(accountCounts.get(row.account) ?? new Map(), row.key)}
                    icon={
                      <span
                        aria-hidden
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          inWorkspace(row.key, workspace) ? 'bg-link' : 'bg-separator'
                        )}
                      />
                    }
                  />
                ))}
              </ul>
            </div>
          )
        )}
        {destination === 'attention' && repositories.length > 0 ? (
          <>
            <h3 className="type-group-label px-2 pt-3 pb-1">Repositories</h3>
            <ul>
              {repositories.map(({ repository, count }) => (
                <ScopeRow
                  key={repository}
                  scope={{ kind: 'repository', repository }}
                  label={label(repository)}
                  count={count}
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
          </>
        ) : null}
      </nav>
      {sources.length > 0 ? (
        <div className="flex shrink-0 flex-col gap-1 border-t border-separator px-4 py-2">
          <ul className="type-hint">
            {sources.map((source) => (
              <li key={`${source.account.host} ${source.account.login}`} className="break-words">
                {source.account.login} · {source.account.host}
                {/* Pull requests and issues are read, and fail, apart. */}
                {source.syncedAt === null
                  ? ' · pull requests not read yet'
                  : ` · pull requests synced ${agoText(Date.parse(source.syncedAt), now)}`}
                {source.incoming.syncedAt === null
                  ? ' · issues not read yet'
                  : ` · issues synced ${agoText(Date.parse(source.incoming.syncedAt), now)}`}
                {source.incoming.problem === null ? '' : ' (latest read failed)'}
                {` · ${source.incoming.repositories.length} ${source.incoming.repositories.length === 1 ? 'repository' : 'repositories'} tracked`}
              </li>
            ))}
          </ul>
          <Button
            ref={manageButton}
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={() => setManaging(true)}
          >
            Manage sources…
          </Button>
        </div>
      ) : null}
      <ManageSourcesDialog
        open={managing}
        onOpenChange={setManaging}
        sources={sources}
        workspace={workspace}
        returnFocus={() =>
          // Back to the button that opened it, or, when a read took it away, the destination shown.
          (
            manageButton.current ??
            destinations.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
          )?.focus()
        }
      />
    </div>
  )
}
