import { ChevronDown, ChevronRight, ExternalLink, RefreshCw } from 'lucide-react'
import { useEffect } from 'react'
import { NotificationMarkdown } from '@/components/notifications/NotificationMarkdown'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import {
  type NotesView,
  releasesOwner,
  shownReleases,
  useReleaseHistoryStore
} from '@/state/release-history-store'
import { Notice } from './Notice'
import { openLink } from './RepositoryActions'
import { keyKeptByControl } from './row-list-keys'
import {
  type PublishedRelease,
  RELEASE_NOTES_LIMIT,
  RELEASE_PAGE_LIMIT,
  RELEASE_PAGE_SIZE,
  type ReleaseHistory,
  type ReleasesProblem,
  type ReleasesRefusal
} from '../../../../shared/release-history-api'
import type { OverviewRow } from '../../../../shared/repository-overview'

const REFUSALS: Record<ReleasesRefusal, string> = {
  'no-gh': 'gh wasn’t found: releases can’t be read.',
  'signed-out': 'gh isn’t signed in: releases can’t be read.',
  'accounts-failed': 'Which accounts gh is signed in to couldn’t be read: releases weren’t read.',
  account: 'gh doesn’t confirm this repository’s account now: its releases aren’t read.',
  'not-tracked':
    'Releases are read only for repositories you track, not archived ones: this one isn’t among them now.',
  archived: 'GitHub reports this repository archived: its releases aren’t read.'
}

const PROBLEMS: Record<ReleasesProblem, string> = {
  'cannot-read':
    'GitHub didn’t show this repository to the signed-in account: it may have no access, or the repository was renamed, moved or deleted.',
  moved:
    'GitHub answers for another repository under this name now: nothing read before is shown. Refresh the repositories to follow it.',
  'release-changed':
    'A release changed since it was listed (removed, made a draft or edited): nothing read is shown. Refresh to list them again.',
  'rate-limited': 'GitHub’s rate limit is used up: releases weren’t read.',
  offline: 'GitHub could not be reached: releases weren’t read.',
  failed: 'The releases couldn’t be read.',
  'unknown-form': 'GitHub answered in a form this app doesn’t know: nothing of it is shown.',
  changed:
    'The account, the repositories read or this page changed while the releases were read: nothing read is shown.'
}

const ERROR = 'The repository’s releases couldn’t be read.'

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** Why no more is read, when nothing more can be asked for; `all-read` only when nothing is missing. */
const ENDS: Record<NonNullable<ReleaseHistory['end']> | 'ended-incomplete', string> = {
  'all-read': 'Every published release GitHub lists was read.',
  'ended-incomplete':
    'GitHub listed no more releases, but this listing is incomplete (see the notes above).',
  'page-limit': `Reading stops at ${RELEASE_PAGE_LIMIT} pages (up to ${RELEASE_PAGE_LIMIT * RELEASE_PAGE_SIZE} releases): older ones are only on GitHub.`,
  stalled:
    'GitHub’s paging stopped: older releases couldn’t be read, and some may be missing. Refresh to list them again.'
}

/** A release's notes, read when it opens: Markdown, its links shown as text, never followed. */
function Notes({ notes }: { notes: NotesView | undefined }): React.JSX.Element | null {
  if (notes === undefined) return null
  if (notes.status === 'reading')
    return (
      <p className="type-description flex items-center gap-2">
        <Spinner className="size-4" aria-hidden /> Reading the release notes…
      </p>
    )
  if (notes.status === 'busy')
    return <p className="type-description">Its notes were being read already: open it again.</p>
  if (notes.status === 'not-listed')
    return (
      <p className="type-description text-warning">
        This release isn’t one the listing shows now: Refresh to list them again.
      </p>
    )
  return (
    <div className="flex flex-col gap-1">
      {notes.notes.trim() === '' ? (
        <p className="type-description">No release notes were written.</p>
      ) : (
        <NotificationMarkdown text={notes.notes} inertLinks />
      )}
      {notes.truncated ? (
        <p className="type-hint">
          Cut at {RELEASE_NOTES_LIMIT.toLocaleString()} characters: the rest is on GitHub.
        </p>
      ) : null}
      <p className="type-hint">Links in the notes aren’t opened from here.</p>
    </div>
  )
}

function ReleaseRow({
  release,
  now
}: {
  release: PublishedRelease
  now: number
}): React.JSX.Element {
  const expanded = useReleaseHistoryStore((state) => state.expanded === release.id)
  const notes = useReleaseHistoryStore((state) => state.notes[release.id])
  const toggle = useReleaseHistoryStore((state) => state.toggle)
  const panel = `release-${release.id}`
  const { url } = release
  return (
    <li className="flex flex-col">
      <button
        type="button"
        data-release={release.id}
        aria-expanded={expanded}
        aria-controls={expanded ? panel : undefined}
        onClick={() => void toggle(release)}
        className="grid w-full grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1 rounded-component px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {expanded ? (
          <ChevronDown className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
        )}
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {release.tag}
              {release.name === release.tag ? null : (
                <span className="text-muted-foreground"> · {release.name}</span>
              )}
            </span>
            {release.prerelease ? <Badge variant="outline">Prerelease</Badge> : null}
          </span>
          <span className="type-hint" title={release.publishedAt}>
            Published {agoText(Date.parse(release.publishedAt), now)}
          </span>
        </span>
      </button>
      {expanded ? (
        <div id={panel} className="flex flex-col gap-2 border-t border-separator px-3 py-2 pl-9">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="type-hint min-w-0 flex-1">
              A published release; it says nothing of how CI went.
            </span>
            {url === null ? null : (
              <Button size="xs" variant="ghost" onClick={() => openLink(url)}>
                Open release
                <ExternalLink aria-hidden />
              </Button>
            )}
          </div>
          <Notes notes={notes} />
        </div>
      ) : null}
    </li>
  )
}

/**
 * The repository's published releases, read when Releases opens and on Refresh only: a page at a
 * time, most recently created first, shown newest published first. Notes are read per release.
 */
export function ReleaseHistorySection({
  row,
  now
}: {
  row: OverviewRow
  now: number
}): React.JSX.Element {
  const owner = releasesOwner(row.account, row.repository)
  // Only this account and repository's listing shows: never another's, even for a moment.
  const view = useReleaseHistoryStore((state) => (state.owner === owner ? state.view : null))
  const loadingMore = useReleaseHistoryStore((state) => state.owner === owner && state.loadingMore)
  const moreBusy = useReleaseHistoryStore((state) => state.owner === owner && state.moreBusy)
  const prereleases = useReleaseHistoryStore((state) => state.owner === owner && state.prereleases)
  const store = useReleaseHistoryStore.getState
  const readable = row.role !== 'contribution' && !row.archived
  const { repository } = row
  const { host, login } = row.account

  // Rows are rebuilt on every read: the listing follows the repository, not the row object.
  useEffect(() => {
    const releases = useReleaseHistoryStore.getState()
    if (readable) void releases.open({ host, login }, repository)
    return () => releases.close()
  }, [readable, host, login, repository])

  const intro = (
    <p className="type-hint">
      Published releases, read when this part opens and on Refresh: {RELEASE_PAGE_SIZE} at a time,
      most recently created first (GitHub doesn’t list them by publication), shown newest published
      first. Drafts are never shown.
    </p>
  )
  if (!readable)
    return (
      <section aria-label="Release history" className="flex flex-col gap-2">
        <h3 className="type-group-label">Release history</h3>
        {intro}
        <p className="type-description">
          {row.archived
            ? 'Archived: its releases aren’t read.'
            : 'Releases aren’t read for repositories you only contribute to.'}
        </p>
      </section>
    )

  const history = view?.status === 'ready' ? view.history : null
  const shown = history === null ? [] : shownReleases(history, prereleases)
  const more = history !== null && history.end === null

  return (
    <section
      aria-label="Release history"
      className="flex flex-col gap-2"
      onKeyDown={(event) => {
        const { expanded, view: listed } = store()
        if (event.key !== 'Escape' || keyKeptByControl(event) || expanded === null) return
        // Escape folds the open release first, from anywhere in the part; the page's Back is next.
        const open = (listed?.status === 'ready' ? listed.history.releases : []).find(
          (each) => each.id === expanded
        )
        if (open === undefined) return
        event.preventDefault()
        event.stopPropagation()
        void store().toggle(open)
        event.currentTarget.querySelector<HTMLElement>(`[data-release="${open.id}"]`)?.focus()
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="type-group-label min-w-0 flex-1">Release history</h3>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={prereleases}
          disabled={history === null}
          onClick={() => store().setPrereleases(!prereleases)}
          className={cn(prereleases && 'bg-selection-inactive')}
        >
          Show prereleases
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={view?.status === 'reading' || loadingMore}
          onClick={() => void store().open({ host, login }, repository)}
        >
          <RefreshCw aria-hidden />
          Refresh releases
        </Button>
      </div>
      {intro}
      {view === null || view.status === 'reading' ? (
        <p className="type-description flex items-center gap-2">
          <Spinner className="size-4" aria-hidden /> Reading releases…
        </p>
      ) : view.status === 'error' ? (
        <Notice tone="error">
          <p>{ERROR}</p>
        </Notice>
      ) : view.status === 'refused' ? (
        <Notice tone="warning">
          <p>{REFUSALS[view.reason]}</p>
        </Notice>
      ) : view.status === 'problem' ? (
        <Notice tone={view.problem === 'changed' ? 'warning' : 'error'}>
          <p>{PROBLEMS[view.problem]}</p>
        </Notice>
      ) : (
        <>
          <p className="type-hint">
            {plural(view.history.releases.length, 'published release')} read from{' '}
            {plural(view.history.pagesRead, 'page')}
            {prereleases ? '' : `, ${plural(shown.length, 'stable one', 'stable ones')} shown`} ·
            read {agoText(Date.parse(view.readAt), now)}.
          </p>
          {view.history.repeated ? (
            <Notice tone="info">
              <p>
                A release came again on a later page: GitHub’s list changed while pages were read,
                so some may be missing. Refresh to list them again.
              </p>
            </Notice>
          ) : null}
          {view.history.unreadable > 0 ? (
            <Notice tone="info">
              <p>
                {plural(view.history.unreadable, 'release')} in a form this app doesn’t know left
                out.
              </p>
            </Notice>
          ) : null}
          {view.history.releases.length === 0 ? (
            view.history.unreadable > 0 ? (
              <p className="type-description text-warning">
                GitHub listed releases, but none read could be shown (see the note above): this
                listing is incomplete.
              </p>
            ) : view.history.end === 'all-read' ? (
              <p className="type-description">GitHub lists no published releases.</p>
            ) : (
              <p className="type-description">
                No published release among those read so far
                {more ? ': older ones may be.' : '.'}
              </p>
            )
          ) : shown.length === 0 ? (
            <p className="type-description">
              None of the {plural(view.history.releases.length, 'release')} read is stable: show
              prereleases{more ? ', or read older releases' : ''}.
            </p>
          ) : (
            <ul aria-label="Releases" className="flex flex-col gap-1">
              {shown.map((release) => (
                <ReleaseRow key={release.id} release={release} now={now} />
              ))}
            </ul>
          )}
          {view.history.end === null ? null : (
            <p className="type-hint">
              {
                ENDS[
                  view.history.end === 'all-read' &&
                  (view.history.unreadable > 0 || view.history.repeated)
                    ? 'ended-incomplete'
                    : view.history.end
                ]
              }
            </p>
          )}
          {moreBusy ? (
            <p className="type-description">
              Older releases weren’t read: another page was being read. Read them again once it
              ends.
            </p>
          ) : null}
          {more ? (
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              disabled={loadingMore}
              onClick={() => void store().more()}
            >
              {loadingMore ? <Spinner className="size-3.5" aria-hidden /> : null}
              Read older releases
            </Button>
          ) : null}
        </>
      )}
    </section>
  )
}
