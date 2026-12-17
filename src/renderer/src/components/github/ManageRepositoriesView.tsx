import { ArrowLeft, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { agoText } from '@/lib/elapsed-time'
import { useDependabotStore } from '@/state/dependabot-store'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import { useRepositoryHealthStore } from '@/state/repository-health-store'
import type {
  AttentionProblem,
  AttentionSource,
  GitHubAccount,
  IncomingRepository,
  TrackingRequest,
  TrackingResult
} from '../../../../shared/github-attention-api'
import { issuesState, stoppedIn, trackedIn } from '../../../../shared/tracked-repositories'
import { Notice } from './Notice'

type Status = 'all' | 'tracked' | 'suggestions' | 'stopped'

const STATUSES: { status: Status; label: string }[] = [
  { status: 'all', label: 'All repositories' },
  { status: 'tracked', label: 'Tracked' },
  { status: 'suggestions', label: 'Suggestions' },
  { status: 'stopped', label: 'Stopped' }
]

const keyOf = (account: GitHubAccount): string => `${account.host} ${account.login}`

const problemLine = (problem: AttentionProblem): string =>
  problem.kind === 'rate-limited'
    ? 'GitHub’s rate limit is used up.'
    : problem.kind === 'offline'
      ? 'GitHub could not be reached.'
      : problem.message

const resultMessage = (result: TrackingResult): string | null =>
  result.status === 'done'
    ? null
    : result.status === 'invalid'
      ? result.message
      : 'gh doesn’t confirm this account now; refresh, then try again.'

type ManageTarget = { account: GitHubAccount; repository: string }

/** Whether focus can go to the element: on the page and shown. */
const shown = (element: HTMLElement | null | undefined): element is HTMLElement =>
  element !== null &&
  element !== undefined &&
  element.isConnected &&
  element.getClientRects().length > 0

/**
 * Back to what opened Manage repositories, once the destination shows again: the control it was
 * opened from, else the row (or the repository's page) it was opened for, else its button in the
 * side panel, else the GitHub view's. Nothing is focused when focus went elsewhere meanwhile.
 */
function focusOpener(opener: HTMLElement | null, target: ManageTarget | null): void {
  const at = document.activeElement
  if (at !== null && at !== document.body && at.isConnected) return
  const key = target === null ? null : `${target.account.host}/${target.repository}`.toLowerCase()
  const row = [...document.querySelectorAll<HTMLElement>('[data-row-header]')].find(
    (each) => each.dataset['key']?.toLowerCase() === key
  )
  const actions =
    target === null
      ? null
      : document.querySelector<HTMLElement>(
          `[aria-label="Actions for ${CSS.escape(target.repository)}"]`
        )
  const next = [
    opener,
    row,
    actions,
    document.querySelector<HTMLElement>('[data-manage-repositories]'),
    document.querySelector<HTMLElement>('[data-view="github"]')
  ].find(shown)
  next?.focus()
}

/** What tracking reads, said plainly, by what is known of the repository. */
function readsLine(
  name: string,
  source: AttentionSource,
  tracked: IncomingRepository | undefined
): string {
  const owned = source.incoming.owned.find(
    (each) => each.repository.toLowerCase() === name.toLowerCase()
  )
  const issues = issuesState(source.incoming, name)
  if (issues === 'archived') return 'Archived: nothing of it is read'
  if (issues === 'off') return 'Issues off · health, security and releases are still read'
  // Whether it has issues on isn't known until it is read: never said to be.
  if (issues === 'unknown') return 'Not read yet'
  const read =
    tracked?.readAt === null || tracked?.readAt === undefined
      ? owned !== undefined && owned.openIssues === 0
        ? 'no open issues'
        : 'issues not read yet'
      : `issues read ${agoText(Date.parse(tracked.readAt), Date.now())}`
  return `Issues on · ${read}`
}

/** How its tasks are told from its issues, when that was read: never a field to name. */
function tasksLine(tracked: IncomingRepository | undefined): string | null {
  const evidence = tracked?.evidence ?? null
  if (evidence === null || evidence.kind === 'none') return null
  if (evidence.kind === 'fields' && evidence.unmapped.length === 0)
    return 'Workflow tasks are recognized and kept out of incoming issues.'
  return 'Some issues may be workflow tasks: they show apart, uncounted.'
}

function Row({
  name,
  details,
  problem,
  action,
  busy,
  onAction
}: {
  name: string
  details: (string | null)[]
  problem?: string | null
  action: 'Stop tracking' | 'Track' | 'Restore'
  busy: boolean
  onAction: (opener: HTMLButtonElement) => void
}): React.JSX.Element {
  return (
    <li className="flex items-center gap-3 border-b border-separator py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate" title={name}>
          {name}
        </span>
        <span className="type-description">
          {details.filter((each) => each !== null).join(' · ')}
        </span>
        {problem === null || problem === undefined ? null : (
          <span className="type-description text-error">{problem}</span>
        )}
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        aria-label={`${action} ${name}`}
        onClick={(event) => onAction(event.currentTarget)}
      >
        {action}
      </Button>
    </li>
  )
}

function Section({
  title,
  count,
  children
}: {
  title: string
  count: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="flex flex-col">
      <h2 className="type-section-title flex items-center gap-2 py-1">
        {title}
        <span className="type-hint">{count}</span>
      </h2>
      <ul className="flex flex-col border-t border-separator">{children}</ul>
    </section>
  )
}

/**
 * One confirmed account's repositories: tracked ones (exceptions first), suggestions from the
 * workspace and the account's pull requests, and those stopped. Mounted per account: another
 * account, or none, leaves nothing typed, searched or asked of this one.
 */
function AccountRepositories({
  source,
  workspace,
  accounts,
  searched
}: {
  source: AttentionSource
  workspace: readonly string[]
  accounts: React.ReactNode
  /** The repository Manage was opened for, searched from the start. */
  searched: string
}): React.JSX.Element {
  const changeTracking = useGitHubAttentionStore((state) => state.changeTracking)
  const [query, setQuery] = useState(searched)
  const [status, setStatus] = useState<Status>('all')
  const [adding, setAdding] = useState(false)
  const [typed, setTyped] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const typedInput = useRef<HTMLInputElement>(null)
  const trackButton = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  /** The Stop tracking button the confirmation was opened from, and whether it was confirmed. */
  const stopOpener = useRef<HTMLButtonElement | null>(null)
  const confirmed = useRef(false)
  const { account, incoming } = source

  useEffect(() => search.current?.focus(), [])
  useEffect(() => {
    if (adding) typedInput.current?.focus()
  }, [adding])

  const change = async (repository: string, kind: TrackingRequest['change']): Promise<boolean> => {
    setBusy(true)
    setMessage(null)
    setDone(null)
    const result = await changeTracking(account, repository, kind)
    setBusy(false)
    // The view closed meanwhile: nothing here is shown any more, and focus is left where it went.
    if (result === null) return false
    setMessage(resultMessage(result))
    // Focus lost with the row or form it was in goes to what was said, while this view shows.
    requestAnimationFrame(() => {
      const at = document.activeElement
      if ((at === null || at === document.body || !at.isConnected) && feedback.current?.isConnected)
        feedback.current.focus()
    })
    if (result.status !== 'done') return false
    setDone(
      kind === 'stop'
        ? `Stopped tracking ${repository}. Tasks projects are unchanged.`
        : `Tracking ${repository}: it is read now. Tasks projects are unchanged.`
    )
    // Their stores forgot it as main answered (see onTrackingAnswered); main's copy is read again.
    void useDependabotStore.getState().read()
    if (useRepositoryHealthStore.getState().view !== null)
      void useRepositoryHealthStore.getState().read()
    return true
  }

  const closeForm = (): void => {
    setAdding(false)
    setTyped('')
    setMessage(null)
    trackButton.current?.focus()
  }

  const matches = (name: string): boolean => name.toLowerCase().includes(query.trim().toLowerCase())
  const known = new Map(incoming.repositories.map((each) => [each.repository.toLowerCase(), each]))
  const prefix = `${account.host}/`
  const inWorkspace = (name: string): boolean =>
    workspace.some((each) => each.toLowerCase() === `${prefix}${name}`.toLowerCase())
  const tracked = trackedIn(incoming)
  const trackedKeys = new Set(tracked.map((each) => each.repository.toLowerCase()))
  const exceptions = tracked.filter(
    (each) => (known.get(each.repository.toLowerCase())?.problem ?? null) !== null
  )
  const healthy = tracked.filter((each) => !exceptions.includes(each))
  // Where the workspace and the account's open pull requests are, once each, neither tracked nor stopped.
  const suggested = new Map<string, { repository: string; workspace: boolean; pr: boolean }>()
  const suggest = (repository: string, from: 'workspace' | 'pr'): void => {
    const key = repository.toLowerCase()
    if (trackedKeys.has(key) || stoppedIn(incoming, repository)) return
    const before = suggested.get(key) ?? { repository, workspace: false, pr: false }
    suggested.set(key, { ...before, [from === 'workspace' ? 'workspace' : 'pr']: true })
  }
  for (const name of workspace)
    if (name.toLowerCase().startsWith(prefix)) suggest(name.slice(prefix.length), 'workspace')
  for (const item of source.items) if (item.kind === 'pull-request') suggest(item.repository, 'pr')
  const suggestions = [...suggested.values()].toSorted((a, b) =>
    a.repository.localeCompare(b.repository)
  )
  const owns = (name: string): boolean =>
    incoming.owned.some((each) => each.repository.toLowerCase() === name.toLowerCase())
  // Exceptions grouped by why, before the rest.
  const reasons = new Map<string, string[]>()
  for (const each of exceptions) {
    const why = known.get(each.repository.toLowerCase())?.problem ?? ''
    reasons.set(why, [...(reasons.get(why) ?? []), each.repository])
  }
  const shows = (section: Status): boolean => status === 'all' || status === section
  const trackedRow = ({ repository, reason }: { repository: string; reason: string }) => {
    const read = known.get(repository.toLowerCase())
    return (
      <Row
        key={repository}
        name={repository}
        details={[
          reason === 'owned' ? 'Owned' : 'Tracked',
          inWorkspace(repository) ? 'Workspace' : null,
          readsLine(repository, source, read),
          tasksLine(read)
        ]}
        problem={read?.problem ?? null}
        action="Stop tracking"
        busy={busy}
        onAction={(opener) => {
          stopOpener.current = opener
          confirmed.current = false
          setStopping(repository)
        }}
      />
    )
  }
  const shownHealthy = healthy.filter((each) => matches(each.repository))
  const shownSuggestions = suggestions.filter((each) => matches(each.repository))
  const shownStopped = incoming.stopped.filter(matches)
  const shownExceptions = [...reasons].flatMap(([why, names]) => {
    const kept = names.filter(matches)
    return kept.length === 0 ? [] : [[why, kept] as const]
  })
  const nothing =
    (!shows('tracked') || shownHealthy.length + shownExceptions.length === 0) &&
    (!shows('suggestions') || shownSuggestions.length === 0) &&
    (!shows('stopped') || shownStopped.length === 0)

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Escape closes the Track form, then clears the search, before it leaves the view.
        if (event.key !== 'Escape' || event.defaultPrevented) return
        if (adding) closeForm()
        else if (query !== '') setQuery('')
        else return
        event.preventDefault()
      }}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-separator px-5 py-2">
        <Input
          ref={search}
          value={query}
          placeholder="Find a repository…"
          aria-label="Find a repository"
          spellCheck={false}
          className="h-control w-56 min-w-0 flex-auto @lg:flex-none"
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select
          value={status}
          onValueChange={(value) => {
            const picked = STATUSES.find((each) => each.status === value)
            if (picked) setStatus(picked.status)
          }}
        >
          <SelectTrigger size="sm" aria-label="Tracking status" className="shrink-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {STATUSES.map((each) => (
              <SelectItem key={each.status} value={each.status}>
                {each.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {accounts}
        <Button
          ref={trackButton}
          size="sm"
          className="ml-auto shrink-0"
          aria-expanded={adding}
          onClick={() => {
            setAdding(!adding)
            setTyped('')
            setMessage(null)
          }}
        >
          <Plus aria-hidden />
          Track repository
        </Button>
      </div>
      {adding ? (
        <form
          aria-label="Track a repository"
          className="flex flex-wrap items-center gap-2 border-b border-separator px-5 py-2"
          onSubmit={(event) => {
            event.preventDefault()
            void change(typed.trim(), 'track').then((tracking) => {
              if (!tracking) return
              setAdding(false)
              setTyped('')
            })
          }}
        >
          <Input
            ref={typedInput}
            value={typed}
            placeholder="owner/repo"
            aria-label="Repository to track"
            spellCheck={false}
            className="h-control w-56 min-w-0 flex-auto @lg:flex-none"
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy || typed.trim() === ''}>
            Track
          </Button>
          <span className="type-hint min-w-0 flex-1">
            Its issues, checks, security alerts and releases are read on this machine. No project is
            added to Tasks.
          </span>
        </form>
      ) : null}
      {/* Kept in sight above the list, however far it is scrolled: whose, and what happened. */}
      <div
        ref={feedback}
        tabIndex={-1}
        className="flex flex-col gap-1 border-b border-separator px-5 py-2 outline-none"
      >
        <p className="type-description">
          {account.login} on {account.host} · Only tracked repositories are monitored. Your own pull
          requests can still appear in Attention: Ignore one there, or Hide from Attention its
          repository in the side panel; Ignored and hidden lists them.
        </p>
        {message === null ? null : (
          <p role="alert" className="type-description text-error">
            {message}
          </p>
        )}
        <p role="status" className="type-description empty:hidden">
          {busy ? 'Changing tracking…' : (done ?? '')}
        </p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-3">
        {shows('tracked') &&
        (incoming.problem !== null || incoming.ownedTotal > incoming.owned.length) ? (
          <Notice tone="warning">
            {incoming.problem === null ? null : (
              <p>
                The latest read of incoming issues failed: {problemLine(incoming.problem)} What is
                shown was read before.
              </p>
            )}
            {incoming.ownedTotal > incoming.owned.length ? (
              <p>
                Only the {incoming.owned.length} most recently updated of your {incoming.ownedTotal}{' '}
                repositories were listed. Others read before stay tracked, with what was read then;
                the rest aren’t read unless you track them by name.
              </p>
            ) : null}
          </Notice>
        ) : null}
        {shows('tracked') && shownExceptions.length > 0 ? (
          <Section
            title="Needs attention"
            count={shownExceptions.reduce((sum, [, names]) => sum + names.length, 0)}
          >
            {shownExceptions.flatMap(([, names]) =>
              names.map((name) =>
                trackedRow({
                  repository: name,
                  reason: tracked.find((each) => each.repository === name)?.reason ?? 'tracked'
                })
              )
            )}
          </Section>
        ) : null}
        {shows('tracked') && shownHealthy.length > 0 ? (
          <Section title="Tracked" count={shownHealthy.length}>
            {shownHealthy.map(trackedRow)}
          </Section>
        ) : null}
        {shows('suggestions') && shownSuggestions.length > 0 ? (
          <Section title="Suggestions" count={shownSuggestions.length}>
            {shownSuggestions.map((each) => (
              <Row
                key={each.repository}
                name={each.repository}
                details={[
                  each.workspace ? 'In this workspace' : null,
                  each.pr ? 'Your pull request' : null,
                  'Not tracked'
                ]}
                action="Track"
                busy={busy}
                onAction={() => void change(each.repository, 'track')}
              />
            ))}
          </Section>
        ) : null}
        {shows('stopped') && shownStopped.length > 0 ? (
          <Section title="Stopped" count={shownStopped.length}>
            {shownStopped.map((name) => (
              <Row
                key={name}
                name={name}
                details={[
                  owns(name) ? 'Owned' : null,
                  'Not read',
                  'Your own pull requests can still appear in Attention'
                ]}
                action="Restore"
                busy={busy}
                onAction={() => void change(name, 'restore')}
              />
            ))}
          </Section>
        ) : null}
        {nothing ? (
          <p className="type-description">
            {query.trim() === ''
              ? 'Nothing here yet: track a repository by its full name.'
              : 'No repositories match. Track one by its full name.'}
          </p>
        ) : null}
      </div>
      <AlertDialog
        open={stopping !== null}
        onOpenChange={(open) => {
          if (!open) setStopping(null)
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // It has no trigger of its own: cancelled, focus goes back to the button it came from;
            // confirmed, to what the change says once it answers.
            event.preventDefault()
            if (!confirmed.current && stopOpener.current?.isConnected) stopOpener.current.focus()
            stopOpener.current = null
          }}
        >
          <AlertDialogTitle>Stop tracking {stopping}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its incoming issues, default-branch health, security alerts and releases stop being
            read, and what was read of them is forgotten on this machine. Your own pull requests
            there can still appear in Attention; to keep them out, Ignore them there or Hide from
            Attention the repository. Tasks projects don’t change, and nothing changes on GitHub.
            Restore it under Stopped at any time.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              primary
              onClick={() => {
                const name = stopping
                confirmed.current = true
                setStopping(null)
                if (name !== null) void change(name, 'stop')
              }}
            >
              Stop tracking
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/**
 * Manage repositories, in the GitHub view's main area over the destination it was opened from:
 * why each repository is read, what is read of it, and Track, Stop tracking and Restore. Back
 * shows the destination again as it was. Nothing here changes Tasks or anything on GitHub.
 */
export function ManageRepositoriesView(): React.JSX.Element {
  const view = useGitHubAttentionStore((state) => state.view)
  const setManaging = useGitHubAttentionStore((state) => state.setManaging)
  const target = useGitHubAttentionStore((state) => state.manageTarget)
  // Opened for a row: its account, one the listing verified, is the one chosen.
  const [chosen, setChosen] = useState<string | null>(() =>
    target === null ? null : keyOf(target.account)
  )
  // What it was opened for: once its account is gone that row is no longer named, even back.
  const [openedFor] = useState(target)
  // What had focus as it opened: Back returns there.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
  )
  const sources = view?.status === 'ready' ? view.sources : []
  const workspace = view?.status === 'ready' ? view.workspaceRepositories : []
  // With several accounts one is chosen, never assumed; a choice gone isn't reused if it returns.
  const source =
    sources.length === 1 ? sources[0] : sources.find((each) => keyOf(each.account) === chosen)
  // Gone, the choice is forgotten as it renders: a returning account isn't chosen again unasked.
  if (chosen !== null && !sources.some((each) => keyOf(each.account) === chosen)) setChosen(null)
  const back = (): void => {
    setManaging(false)
    // Once the destination shows again: until then nothing of it can take focus.
    // Its account lost meanwhile: neither the row nor what opened it is sought out again.
    const kept = openedFor === null || target === openedFor
    requestAnimationFrame(() => focusOpener(kept ? opener : null, kept ? target : null))
  }
  const accounts =
    sources.length > 1 ? (
      <Select value={source === undefined ? '' : keyOf(source.account)} onValueChange={setChosen}>
        <SelectTrigger size="sm" aria-label="Account" className="max-w-full shrink-0">
          <SelectValue placeholder="Choose an account" />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {sources.map((each) => (
            <SelectItem key={keyOf(each.account)} value={keyOf(each.account)}>
              {each.account.login} · {each.account.host}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : null

  return (
    <div
      className="@container flex min-w-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Escape a menu or confirmation handled is theirs; one shown over the view isn't in it.
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        )
          return
        event.preventDefault()
        back()
      }}
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-separator px-5 py-3">
        <h1 className="type-page-title min-w-0 flex-1 truncate">Manage repositories</h1>
        <Button size="sm" variant="outline" onClick={back}>
          <ArrowLeft aria-hidden />
          Back
        </Button>
      </header>
      {source === undefined && sources.length > 1 ? (
        <div className="flex flex-col items-start gap-2 px-5 py-3">
          <p className="type-description">
            gh is signed in to several accounts: choose whose repositories to manage.
          </p>
          {accounts}
        </div>
      ) : source === undefined ? (
        <div className="px-5 py-3">
          {view === null ? (
            <p className="type-description">Reading which accounts gh is signed in to…</p>
          ) : (
            <Notice tone="warning">
              <p>
                {view.status === 'no-gh'
                  ? 'gh, the GitHub CLI, isn’t on your shell’s PATH: nothing can be tracked.'
                  : view.status === 'signed-out'
                    ? 'Sign in to GitHub with gh to track repositories.'
                    : view.status === 'failed'
                      ? view.message
                      : 'No account is signed in.'}
              </p>
            </Notice>
          )}
        </div>
      ) : (
        <AccountRepositories
          key={keyOf(source.account)}
          source={source}
          workspace={workspace}
          accounts={accounts}
          searched={
            target !== null && keyOf(target.account) === keyOf(source.account)
              ? target.repository
              : ''
          }
        />
      )}
    </div>
  )
}
