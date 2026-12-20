import { ChevronDown, ChevronRight, CircleCheck, CircleDot, ExternalLink } from 'lucide-react'
import { forwardRef, useEffect, useRef } from 'react'
import { NotificationMarkdown } from '@/components/notifications/NotificationMarkdown'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { countedNoun } from '@/lib/counted-noun'
import { agoText, elapsedSince } from '@/lib/elapsed-time'
import {
  accountId,
  type AuthoredRead,
  detailsKey,
  useGitHubAttentionStore
} from '@/state/github-attention-store'
import {
  type AuthoredEntry,
  authoredShown,
  type QueueScope,
  sameScope
} from '../../../../shared/github-attention'
import {
  AUTHORED_LIMIT,
  AUTHORED_MAX_PAGES,
  type AuthoredIssue,
  type AuthoredState,
  type GitHubAccount,
  SEARCH_CAP
} from '../../../../shared/github-attention-api'
import { LaunchAgentButton } from './LaunchAgent'
import { plainLine, ResponseView } from './AttentionRow'
import { Notice } from './Notice'

const workflowNote = (item: AuthoredIssue): string | null =>
  item.workflow === 'task'
    ? 'Workflow task'
    : item.workflow === 'uncertain'
      ? 'May be a task'
      : null

/** Every account's own issues as listed, in one list. */
const authoredEntries = (authored: Record<string, AuthoredRead>): AuthoredEntry[] =>
  Object.values(authored).flatMap((read) =>
    (read.listing?.items ?? []).map((item) => ({ item, account: read.account }))
  )

/** Errors and incomplete-read warnings stay above the list so problems are never missed. */
function ListingTopNotices({
  read,
  many
}: {
  read: AuthoredRead
  /** More than one account is listed: each notice names its account. */
  many: boolean
}): React.JSX.Element | null {
  const { account, listing, problem } = read
  const who = many ? ` for ${account.login} on ${account.host}` : ''
  const things = listing?.state === 'closed' ? 'closed issues' : 'open issues'
  if (problem === null && listing?.incomplete !== true) return null
  return (
    <>
      {problem === null ? null : (
        <Notice tone="error">
          <p className="wrap-anywhere">
            Reading your issues{who} failed: {problem}{' '}
            {listing !== null && listing.items.length > 0
              ? 'Those read before are shown; the list is incomplete.'
              : 'Nothing is listed, which doesn’t mean there are none.'}
          </p>
        </Notice>
      )}
      {listing?.incomplete ? (
        <Notice tone="warning">
          <p className="wrap-anywhere">
            {listing.skipped > 0
              ? `${listing.skipped} ${listing.skipped === 1 ? 'result' : 'results'} of GitHub’s search${who} couldn’t be shown here (in an organization this account can’t read here, changed while read, or in a form this app doesn’t know).`
              : `GitHub counts ${listing.total} ${things}${who}, which doesn’t match what could be read.`}{' '}
            The list may be missing some of your issues.
          </p>
        </Notice>
      ) : null}
    </>
  )
}

/** Paging and cap notices sit below the list so issue titles start at the top. */
function ListingFooter({
  read,
  many,
  onLoadMore
}: {
  read: AuthoredRead
  many: boolean
  onLoadMore: (account: GitHubAccount, button: HTMLButtonElement) => void
}): React.JSX.Element | null {
  const { account, listing, reading } = read
  if (listing === null || (!listing.capped && !listing.more)) return null
  const who = many ? ` for ${account.login} on ${account.host}` : ''
  const things = listing.state === 'closed' ? 'closed issues' : 'open issues'
  return (
    <>
      {listing.more ? (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <p className="type-hint min-w-0 tabular-nums wrap-anywhere">
            {listing.items.length} of {listing.total} {things} read{who}.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={reading}
            onClick={(event) => onLoadMore(account, event.currentTarget)}
          >
            {reading ? <Spinner className="size-3.5" aria-hidden /> : null}
            Load more
          </Button>
        </div>
      ) : null}
      {listing.capped ? (
        <Notice tone="info">
          <p className="wrap-anywhere">
            Showing {listing.items.length} of your {listing.total} {things}
            {who}, most recently updated first: at most {AUTHORED_LIMIT} are read here, in{' '}
            {AUTHORED_MAX_PAGES} pages. The rest are on GitHub.
            {listing.total > SEARCH_CAP
              ? ` GitHub’s search reaches at most ${SEARCH_CAP.toLocaleString()} of them.`
              : ''}
          </p>
        </Notice>
      ) : null}
    </>
  )
}

type PendingLoadMoreFocus = {
  accountKey: string
  button: HTMLButtonElement
  knownKeys: ReadonlySet<string>
  scope: QueueScope
  hideTasks: boolean
  query: string
  listedState: AuthoredState
}

/**
 * Created by me: the issues the signed-in accounts opened, in any repository they can see, read on
 * demand and kept only while it shows. Says what the scope, the task filter or the search hid.
 */
export function AuthoredIssues({
  workspace,
  scopeLabel,
  now,
  onFocusSearch,
  onFocusScope,
  onFocusHideTasks,
  onFocusState
}: {
  workspace: readonly string[]
  scopeLabel: string
  now: number
  onFocusSearch: () => void
  onFocusScope: () => void
  onFocusHideTasks: () => void
  onFocusState: (state: AuthoredState) => void
}): React.JSX.Element {
  const authored = useGitHubAttentionStore((state) => state.authored)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const hideTasks = useGitHubAttentionStore((state) => state.hideTasks)
  const query = useGitHubAttentionStore((state) => state.authoredQuery)
  const listedState = useGitHubAttentionStore((state) => state.authoredState)
  const selected = useGitHubAttentionStore((state) => state.selected)
  const expanded = useGitHubAttentionStore((state) => state.expanded)
  const store = useGitHubAttentionStore.getState
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const pendingLoadMore = useRef<PendingLoadMoreFocus | null>(null)
  const reads = Object.values(authored)
  const { shown, outOfScope, tasks, unmatched } = authoredShown(
    authoredEntries(authored),
    scope,
    hideTasks,
    query,
    workspace
  )
  // Refresh asks gh for the accounts first: until then nothing is listed, and it says so.
  const checking = useGitHubAttentionStore((state) => state.authoredChecking)
  const reading = reads.some((read) => read.reading)
  // Only a listing read in full, with nothing failing and nothing more to read, is a clean zero.
  const settled =
    reads.length > 0 &&
    reads.every(
      (read) =>
        !read.reading &&
        read.problem === null &&
        read.listing !== null &&
        !read.listing.more &&
        !read.listing.capped &&
        !read.listing.incomplete &&
        read.listing.total === 0
    )
  const listed = reads.reduce((sum, read) => sum + (read.listing?.items.length ?? 0), 0)
  const things = listedState === 'closed' ? 'closed issues' : 'open issues'
  const other = listedState === 'closed' ? 'open' : 'closed'

  const focusRow = (key: string): void => {
    store().select(key)
    rows.current.get(key)?.focus()
  }

  // After Load more settles (including on the final page when its button unmounts), move focus to
  // the first newly visible row only while the user has not moved elsewhere or changed filters.
  useEffect(() => {
    const pending = pendingLoadMore.current
    if (pending === null) return
    const read = authored[pending.accountKey]
    if (
      read === undefined ||
      !sameScope(pending.scope, scope) ||
      pending.hideTasks !== hideTasks ||
      pending.query !== query ||
      pending.listedState !== listedState
    ) {
      pendingLoadMore.current = null
      return
    }
    if (read.reading) return
    pendingLoadMore.current = null
    const at = document.activeElement
    const stillHere =
      at === null || at === document.body || !at.isConnected || at === pending.button
    if (!stillHere) return
    const firstNew = shown.find((entry) => !pending.knownKeys.has(entry.item.key))
    if (firstNew !== undefined) {
      const row = rows.current.get(firstNew.item.key)
      if (row?.isConnected) {
        store().select(firstNew.item.key)
        row.focus()
        return
      }
    }
    if (pending.button.isConnected && !pending.button.disabled) {
      pending.button.focus()
      return
    }
    const lastShown = shown.at(-1)
    if (lastShown !== undefined) {
      const lastRow = rows.current.get(lastShown.item.key)
      if (lastRow?.isConnected) {
        store().select(lastShown.item.key)
        lastRow.focus()
        return
      }
    }
    onFocusSearch()
  }, [authored, hideTasks, listedState, onFocusSearch, query, scope, shown, store])

  const loadMore = (account: GitHubAccount, button: HTMLButtonElement): void => {
    pendingLoadMore.current = {
      accountKey: accountId(account),
      button,
      knownKeys: new Set(shown.map((entry) => entry.item.key)),
      scope,
      hideTasks,
      query,
      listedState
    }
    void store().moreAuthored(account)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    // Arrow keys move between rows only from a row: in its details they stay with what has focus.
    const onRow =
      event.target instanceof HTMLElement && event.target.closest('[data-key]') === event.target
    if (event.defaultPrevented || (event.key !== 'Escape' && !onRow)) return
    const index = shown.findIndex((entry) => entry.item.key === selected)
    if (event.key === 'Escape' && expanded !== null) {
      const key = expanded
      store().setExpanded(null)
      focusRow(key)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = shown[index === -1 ? 0 : Math.min(shown.length - 1, Math.max(0, index + step))]
      if (next) focusRow(next.item.key)
    } else return
    event.preventDefault()
  }

  const hasScopeHidden = outOfScope > 0 && scope.kind !== 'all'
  const hasTasksHidden = tasks > 0
  const hasSearchHidden = unmatched > 0
  const hasHidden = hasScopeHidden || hasTasksHidden || hasSearchHidden
  const filteredEmpty = shown.length === 0 && hasHidden
  const hiddenReasons = [
    hasScopeHidden ? `${outOfScope} outside ${scopeLabel}` : null,
    hasTasksHidden ? `${countedNoun(tasks, 'workflow task')} hidden` : null,
    hasSearchHidden
      ? `${countedNoun(unmatched, 'listed issue')} ${unmatched === 1 ? 'doesn’t' : 'don’t'} match your search`
      : null
  ].filter((part) => part !== null)

  return (
    <>
      {reads.map((read) => (
        <ListingTopNotices key={accountId(read.account)} read={read} many={reads.length > 1} />
      ))}
      {shown.length > 0 && hasHidden ? (
        <div role="status" className="type-hint flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {hasScopeHidden ? (
            <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 wrap-anywhere">
                {outOfScope} outside {scopeLabel}
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  store().setScope({ kind: 'all' })
                  onFocusScope()
                }}
              >
                Show all repositories
              </Button>
            </span>
          ) : null}
          {hasTasksHidden ? (
            <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-2">
              <span>{countedNoun(tasks, 'workflow task')} hidden</span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  store().setHideTasks(false)
                  onFocusHideTasks()
                }}
              >
                Show workflow tasks
              </Button>
            </span>
          ) : null}
          {hasSearchHidden ? (
            <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-2">
              <span>
                {countedNoun(unmatched, 'listed issue')} {unmatched === 1 ? 'doesn’t' : 'don’t'}{' '}
                match your search
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  store().setAuthoredQuery('')
                  onFocusSearch()
                }}
              >
                Clear search
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
      {shown.length === 0 && (checking || reading) && listed === 0 ? (
        <p role="status" className="type-description flex items-center gap-2 py-6">
          <Spinner className="size-4" aria-hidden />{' '}
          {checking ? 'Checking your GitHub account…' : 'Reading your issues on GitHub…'}
        </p>
      ) : null}
      {filteredEmpty ? (
        <div
          role="status"
          className="mx-auto flex w-full max-w-md min-w-0 flex-col items-center gap-2.5 py-8 text-center"
        >
          <p className="type-description max-w-full wrap-anywhere">{hiddenReasons.join(' · ')}.</p>
          <div className="flex flex-wrap justify-center gap-2">
            {hasSearchHidden ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  store().setAuthoredQuery('')
                  onFocusSearch()
                }}
              >
                Clear search
              </Button>
            ) : null}
            {hasScopeHidden ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  store().setScope({ kind: 'all' })
                  onFocusScope()
                }}
              >
                Show all repositories
              </Button>
            ) : null}
            {hasTasksHidden ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  store().setHideTasks(false)
                  onFocusHideTasks()
                }}
              >
                Show workflow tasks
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {settled && listed === 0 ? (
        <div className="mx-auto flex w-full max-w-md min-w-0 flex-col items-center gap-2.5 py-8 text-center">
          <p className="type-description max-w-full wrap-anywhere">
            You have no {things} on GitHub.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              store().setAuthoredState(other)
              onFocusState(other)
            }}
          >
            Show {other} issues
          </Button>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <section aria-label="Created by me" onKeyDown={onKeyDown}>
          <ul className="border-t border-separator">
            {shown.map(({ item, account }) => (
              <AuthoredRow
                key={`${accountId(account)} ${item.key}`}
                ref={(element) => {
                  if (element) rows.current.set(item.key, element)
                  else rows.current.delete(item.key)
                }}
                account={account}
                item={item}
                selected={selected === item.key}
                expanded={expanded === item.key}
                now={now}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {reads.map((read) => (
        <ListingFooter
          key={accountId(read.account)}
          read={read}
          many={reads.length > 1}
          onLoadMore={loadMore}
        />
      ))}
    </>
  )
}

type RowProps = {
  account: GitHubAccount
  item: AuthoredIssue
  selected: boolean
  expanded: boolean
  now: number
}

/** One of the user's own issues, and its details below it when expanded. */
const AuthoredRow = forwardRef<HTMLButtonElement, RowProps>(function AuthoredRow(
  { account, item, selected, expanded, now },
  ref
) {
  const store = useGitHubAttentionStore.getState
  const open = item.state === 'open'
  const Icon = open ? CircleDot : CircleCheck
  const tone = open ? 'text-success' : 'text-muted-foreground'
  const label = open ? 'Open' : 'Closed'
  const note = workflowNote(item)
  const detailsId = `authored-details-${item.key}`
  const Chevron = expanded ? ChevronDown : ChevronRight
  const start = plainLine(item.excerpt)
  const summary =
    start !== '' && item.comments === 0
      ? start
      : [countedNoun(item.comments, 'comment'), start === '' ? null : start]
          .filter((part) => part !== null)
          .join(' · ')
  return (
    <li
      className="border-b border-separator last:border-b-0"
      onFocus={() => store().select(item.key)}
    >
      <button
        ref={ref}
        type="button"
        data-key={item.key}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        aria-current={selected || undefined}
        onClick={() => store().setExpanded(expanded ? null : item.key)}
        className={cn(
          'grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-component px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @3xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,16rem)_3rem_auto]',
          selected ? 'bg-selection-inactive' : 'hover:bg-row-hover'
        )}
      >
        <span className={cn('flex items-center', tone)}>
          <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
          <span className="sr-only">{label}</span>
        </span>
        <span className="min-w-0">
          <span className="type-section-title line-clamp-2 @3xl:block @3xl:truncate">
            {item.title}
          </span>
          <span className="type-hint flex min-w-0 items-center gap-1 whitespace-nowrap @3xl:hidden">
            <span className="truncate">{item.repository}</span>
            <span className="shrink-0">#{item.number}</span>
            {note === null ? null : (
              <span className={cn('shrink-0', item.workflow === 'uncertain' && 'text-warning')}>
                · {note}
              </span>
            )}
          </span>
          <span className="type-description block truncate">{summary}</span>
        </span>
        <span className="type-description hidden min-w-0 justify-end gap-1 whitespace-nowrap @3xl:flex">
          <span className="truncate">{item.repository}</span>
          <span className="shrink-0">#{item.number}</span>
          {note === null ? null : (
            <span className={cn('shrink-0', item.workflow === 'uncertain' && 'text-warning')}>
              · {note}
            </span>
          )}
        </span>
        <span className="type-hint text-right tabular-nums @max-3xl:hidden">
          {elapsedSince(Date.parse(item.updatedAt), now)}
        </span>
        <span className="flex items-center gap-2">
          <span className="type-hint tabular-nums @3xl:hidden">
            {elapsedSince(Date.parse(item.updatedAt), now)}
          </span>
          <Chevron className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        </span>
      </button>
      {expanded ? <AuthoredDetails id={detailsId} account={account} item={item} now={now} /> : null}
    </li>
  )
})

/** The issue's excerpt at once, then its whole body and latest comments, read for it alone. */
function AuthoredDetails({
  id,
  account,
  item,
  now
}: {
  id: string
  account: GitHubAccount
  item: AuthoredIssue
  now: number
}): React.JSX.Element {
  const details = useGitHubAttentionStore((state) => state.details[detailsKey(account, item.key)])
  const readDetails = useGitHubAttentionStore((state) => state.readDetails)
  const missing = details === undefined
  useEffect(() => {
    if (missing) void readDetails(account, item.key)
  }, [account, item.key, readDetails, missing])
  const read = details !== undefined && details !== 'reading' && details.status === 'read'
  const body = read ? details.details.body : item.excerpt
  const responses = read ? details.details.responses.toReversed() : []
  return (
    <section
      id={id}
      aria-label={`Details of ${item.title}`}
      className="mx-3 mb-3 flex flex-col gap-3 rounded-component border border-separator px-4 py-3"
    >
      <p className="type-description wrap-anywhere">
        {item.host}/{item.repository} #{item.number} · {item.state === 'open' ? 'Open' : 'Closed'} ·
        updated {agoText(Date.parse(item.updatedAt), now)} · {countedNoun(item.comments, 'comment')}
      </p>
      {item.workflow === 'task' ? (
        <p className="type-description">
          Its repository’s workflow field holds a stage for it: it is a workflow task.
        </p>
      ) : item.workflow === 'uncertain' ? (
        <p className="type-description text-warning">
          This may be a workflow task: its repository’s fields couldn’t tell, so it is never hidden
          as one.
        </p>
      ) : null}
      {body.trim() === '' ? (
        <p className="type-description">The issue has no description.</p>
      ) : (
        <NotificationMarkdown text={body} />
      )}
      {details === 'reading' ? (
        <p className="type-hint">Reading the whole issue…</p>
      ) : details?.status === 'failed' ? (
        <p className="type-hint text-error">
          The whole issue couldn’t be read: {details.message} Shown is its start.
        </p>
      ) : details?.status === 'unavailable' ? (
        <p className="type-hint">
          The whole issue can’t be read for this account now. Shown is its start.
        </p>
      ) : null}
      {responses.length > 0 ? (
        <ol aria-label="Comments" className="flex flex-col gap-3">
          {responses.map((response) => (
            <li key={response.id}>
              <ResponseView response={response} now={now} />
            </li>
          ))}
        </ol>
      ) : null}
      {read && details.details.responsesPartial ? (
        <p className="type-hint">Earlier comments are on GitHub.</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {item.state === 'open' ? (
          <LaunchAgentButton
            size="sm"
            variant="outline"
            account={account}
            repository={item.repository}
            subject={{ kind: 'issue', key: item.key, id: null }}
          />
        ) : null}
        <Button
          size="sm"
          onClick={() =>
            void window.desktop
              .openWebLink(item.url)
              .catch(() => console.error('Opening the link failed.'))
          }
        >
          Open issue
          <ExternalLink aria-hidden />
        </Button>
      </div>
    </section>
  )
}
