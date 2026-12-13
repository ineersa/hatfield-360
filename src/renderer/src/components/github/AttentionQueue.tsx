import { ChevronDown, ChevronRight, RefreshCw, Search } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { CopyableCommand } from '@/components/git/CopyableCommand'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import {
  type QueueSection,
  useAttentionView,
  useGitHubAttentionStore
} from '@/state/github-attention-store'
import { useGitHubBriefStore } from '@/state/github-brief-store'
import { queueGroups, type QueueEntry } from '../../../../shared/github-attention'
import type { AttentionSource } from '../../../../shared/github-attention-api'
import { briefBasis, briefEntries } from '../../../../shared/github-brief'
import { AttentionBrief, BriefButton } from './AttentionBrief'
import { AttentionRow } from './AttentionRow'

const SECTIONS: { section: QueueSection; title: string }[] = [
  { section: 'needs-you', title: 'Needs you' },
  { section: 'waiting', title: 'Waiting on others' },
  { section: 'quiet', title: 'Quiet for 14+ days' },
  { section: 'set-aside', title: 'Reviewed and snoozed' }
]

function Notice({
  tone,
  children
}: {
  tone: 'info' | 'warning' | 'error'
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="status"
      className={cn(
        'flex flex-col gap-2 rounded-banner border px-3 py-2',
        tone === 'info' && 'border-info-border bg-info-background',
        tone === 'warning' && 'border-warning-border bg-warning-background',
        tone === 'error' && 'border-error-border bg-error-background'
      )}
    >
      {children}
    </div>
  )
}

/** What went wrong with an account's latest refresh, and what the queue shows instead. */
function SourceNotices({
  source,
  now
}: {
  source: AttentionSource
  now: number
}): React.JSX.Element {
  const who = `${source.account.login} on ${source.account.host}`
  const synced =
    source.syncedAt === null
      ? 'Nothing has been read yet.'
      : `Showing what was read ${agoText(Date.parse(source.syncedAt), now)}.`
  const { problem } = source
  return (
    <>
      {problem?.kind === 'rate-limited' ? (
        <Notice tone="warning">
          <p>
            GitHub’s rate limit for {who} is used up; try again later. {synced}
          </p>
        </Notice>
      ) : problem?.kind === 'offline' ? (
        <Notice tone="warning">
          <p>
            GitHub could not be reached for {who}. {synced}
          </p>
        </Notice>
      ) : problem?.kind === 'failed' ? (
        <Notice tone="error">
          <p>
            Reading pull requests for {who} failed: {problem.message} {synced}
          </p>
        </Notice>
      ) : null}
      {source.total > source.items.length ? (
        <Notice tone="info">
          <p>
            Showing the {source.items.length} most recently updated of {source.total} open pull
            requests by {who}; the rest are not in this queue.
          </p>
        </Notice>
      ) : null}
    </>
  )
}

/** Why there is no queue at all: no gh, signed out, or gh failing. */
function Unavailable(): React.JSX.Element | null {
  const view = useGitHubAttentionStore((state) => state.view)
  if (view?.status === 'no-gh')
    return (
      <Notice tone="warning">
        <p>Attention lists your pull requests through the GitHub CLI, gh, on your shell’s PATH.</p>
        <p className="type-description">Install it from cli.github.com, sign in, then refresh:</p>
        <CopyableCommand command="gh auth login" />
      </Notice>
    )
  if (view?.status === 'signed-out')
    return (
      <Notice tone="warning">
        <p>
          gh isn’t signed in to github.com or a GitHub Enterprise Cloud host. Sign in, then refresh:
        </p>
        <CopyableCommand command="gh auth login" />
      </Notice>
    )
  if (view?.status === 'failed')
    return (
      <Notice tone="error">
        <p>gh couldn’t say which account it is signed in to: {view.message}</p>
      </Notice>
    )
  return null
}

/**
 * The GitHub view's main area: the signed-in user's open pull requests, grouped by who has to act,
 * most pressing first. Rows expand in place; Reviewed and Snooze set one aside on this machine.
 */
export function AttentionQueue(): React.JSX.Element {
  const view = useGitHubAttentionStore((state) => state.view)
  const refreshing = useGitHubAttentionStore((state) => state.refreshing)
  const error = useGitHubAttentionStore((state) => state.error)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const query = useGitHubAttentionStore((state) => state.query)
  const selected = useGitHubAttentionStore((state) => state.selected)
  const expanded = useGitHubAttentionStore((state) => state.expanded)
  const collapsed = useGitHubAttentionStore((state) => state.collapsed)
  const undo = useGitHubAttentionStore((state) => state.undo)
  const notice = useGitHubAttentionStore((state) => state.notice)
  const focus = useGitHubAttentionStore((state) => state.focus)
  const now = useGitHubAttentionStore((state) => state.now)
  const store = useGitHubAttentionStore.getState
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const list = useRef<HTMLDivElement>(null)
  useAttentionView()

  // A triage or Undo rendered: focus goes to the row it named, or to the list when that's gone.
  useEffect(() => {
    if (focus === null) return
    const row = focus.key === null ? undefined : rows.current.get(focus.key)
    if (row) row.focus()
    else list.current?.focus()
    store().focused(row ? focus.key : null)
  }, [focus, store])

  const sources = view?.status === 'ready' ? view.sources : []
  const workspace = view?.status === 'ready' ? view.workspaceRepositories : []
  const groups = queueGroups(sources, scope, query, workspace, now)
  const searching = query.trim() !== ''
  const open = (section: QueueSection): boolean => searching || !collapsed[section]
  // The rows on screen, in order, for the arrow keys.
  const visible: QueueEntry[] = SECTIONS.flatMap(({ section }) =>
    open(section) ? groups[section] : []
  )
  const shownCount = SECTIONS.reduce((sum, { section }) => sum + groups[section].length, 0)
  const everyItem = sources.reduce((sum, source) => sum + source.items.length, 0)
  const neverRead = sources.length > 0 && sources.every((source) => source.syncedAt === null)
  const scopeLabel =
    scope.kind === 'all'
      ? 'All contributions'
      : scope.kind === 'workspace'
        ? 'Current workspace'
        : scope.repository.slice(scope.repository.indexOf('/') + 1)

  // The brief covers the Needs you items on screen, for the accounts and scope shown.
  const briefOwner = JSON.stringify([sources.map(({ account }) => account), scope])
  const needsYou = open('needs-you') ? groups['needs-you'] : []
  // Out of date is judged on what the brief was asked for, not the search or sections shown now.
  const briefQuery = useGitHubBriefStore((state) => state.query)
  const brief = (): void =>
    void useGitHubBriefStore.getState().prepare({ scope, query }, briefOwner, needsYou.length)
  const unfiltered = queueGroups(sources, scope, '', workspace, now)
  const sectionOf = (key: string): QueueSection | undefined =>
    SECTIONS.find(({ section }) => unfiltered[section].some((entry) => entry.item.key === key))
      ?.section
  const reveal = (key: string): void => {
    const section = sectionOf(key)
    if (section === undefined) return
    store().reveal(key, section, !groups[section].some((entry) => entry.item.key === key))
  }

  const focusRow = (key: string): void => {
    store().select(key)
    rows.current.get(key)?.focus()
  }
  const onKeyDown = (event: React.KeyboardEvent): void => {
    // A menu open over the queue (Snooze) has arrow keys of its own.
    if (
      event.defaultPrevented ||
      (event.target instanceof Element && event.target.closest('[role="menu"]') !== null)
    )
      return
    const index = visible.findIndex((entry) => entry.item.key === selected)
    if (event.key === 'Escape' && expanded !== null) {
      const key = expanded
      store().setExpanded(null)
      focusRow(key)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next =
        visible[index === -1 ? 0 : Math.min(visible.length - 1, Math.max(0, index + step))]
      if (next) focusRow(next.item.key)
    } else return
    event.preventDefault()
  }

  return (
    <div className="@container flex min-w-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-separator px-5 py-3">
        <h1 className="type-page-title">Attention</h1>
        <span className="type-description min-w-0 flex-1 truncate">{scopeLabel}</span>
        {refreshing ? (
          <span className="type-hint flex items-center gap-1.5">
            <Spinner className="size-3.5" aria-hidden />
            Reading GitHub…
          </span>
        ) : null}
        {view?.status === 'ready' ? <BriefButton onBrief={brief} /> : null}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Refresh"
          disabled={refreshing || view?.status === undefined}
          onClick={() => void store().refresh()}
        >
          <RefreshCw aria-hidden />
        </Button>
        <label className="relative w-full @2xl:w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Find a pull request"
            placeholder="Find a title, repo or #…"
            value={query}
            onChange={(event) => store().setQuery(event.target.value)}
            className="pl-8"
          />
        </label>
      </header>
      <div
        ref={list}
        tabIndex={-1}
        aria-label="Attention queue"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-3 focus-visible:outline-none"
      >
        {view === null && error === null ? (
          <p className="type-description flex items-center gap-2">
            <Spinner className="size-4" aria-hidden /> Looking for gh…
          </p>
        ) : null}
        {error === null ? null : (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        )}
        <Unavailable />
        <AttentionBrief
          owner={briefOwner}
          basis={briefBasis(
            sources,
            briefEntries(sources, scope, briefQuery, workspace, now).entries
          )}
          now={now}
          present={(key) => sectionOf(key) !== undefined}
          onBrief={brief}
          onReveal={reveal}
        />
        {sources.map((source) => (
          <SourceNotices
            key={`${source.account.host} ${source.account.login}`}
            source={source}
            now={now}
          />
        ))}
        {notice === null ? null : (
          <Notice tone="info">
            <p>{notice}</p>
          </Notice>
        )}
        {undo === null ? null : (
          <div
            role="status"
            className="flex items-center gap-3 rounded-banner bg-hover px-3 py-1.5"
          >
            <p className="min-w-0 flex-1 truncate">
              {undo.done}: {undo.title}
            </p>
            <Button size="xs" variant="outline" onClick={() => void store().undoTriage()}>
              Undo
            </Button>
          </div>
        )}
        {view?.status === 'ready' && shownCount === 0 ? (
          <p className="type-description py-6 text-center">
            {neverRead
              ? refreshing
                ? 'Reading your open pull requests…'
                : 'Your open pull requests haven’t been read yet.'
              : searching
                ? `No pull request matches “${query.trim()}”.`
                : everyItem === 0
                  ? 'You have no open pull requests.'
                  : scope.kind === 'workspace'
                    ? 'None of your open pull requests are in this workspace’s repositories.'
                    : 'No open pull requests here.'}
          </p>
        ) : null}
        {SECTIONS.map(({ section, title }) => {
          const entries = groups[section]
          if (entries.length === 0) return null
          const shown = open(section)
          const Chevron = shown ? ChevronDown : ChevronRight
          return (
            <section key={section} aria-label={title}>
              <h2>
                <button
                  type="button"
                  aria-expanded={shown}
                  disabled={searching}
                  onClick={() => store().toggleSection(section)}
                  className="type-section-title flex items-center gap-1.5 rounded-component py-1 pr-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Chevron
                    className="size-4 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                  {title}
                  <span className="type-hint">{entries.length}</span>
                </button>
              </h2>
              {shown ? (
                <ul className="mt-1 border-t border-separator">
                  {entries.map(({ item, account }) => (
                    <AttentionRow
                      key={item.key}
                      ref={(element) => {
                        if (element) rows.current.set(item.key, element)
                        else rows.current.delete(item.key)
                      }}
                      item={item}
                      quiet={section === 'quiet'}
                      setAside={section === 'set-aside'}
                      selected={selected === item.key}
                      expanded={expanded === item.key}
                      now={now}
                      onSelect={() => store().select(item.key)}
                      onToggle={() => store().setExpanded(expanded === item.key ? null : item.key)}
                      onTriage={(action) => {
                        // Focus stays in the list: on the row that came back, else the next row,
                        // else the one before, else the list itself.
                        const at = visible.findIndex((entry) => entry.item.key === item.key)
                        const near = visible[at + 1] ?? visible[at - 1]
                        void store().triage(
                          account,
                          item,
                          action,
                          action === 'clear' ? item.key : (near?.item.key ?? null)
                        )
                      }}
                    />
                  ))}
                </ul>
              ) : null}
            </section>
          )
        })}
      </div>
    </div>
  )
}
