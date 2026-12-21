import {
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CircleHelp,
  CircleDashed,
  CircleX,
  Clock,
  Check,
  EllipsisVertical,
  ExternalLink,
  EyeOff,
  FileDiff,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  MessageSquareReply,
  SquareTerminal,
  Undo2,
  type LucideIcon
} from 'lucide-react'
import { forwardRef, Fragment, useEffect } from 'react'
import { NotificationMarkdown } from '@/components/notifications/NotificationMarkdown'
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
import { LaunchAgentButton, LaunchAgentSubmenu, useLinkedTerminals } from './LaunchAgent'
import { cn } from '@/lib/class-names'
import { countedNoun } from '@/lib/counted-noun'
import { agoText, elapsedSince } from '@/lib/elapsed-time'
import { detailsKey, useGitHubAttentionStore } from '@/state/github-attention-store'
import type {
  AttentionItem,
  AttentionReason,
  AttentionResponse,
  GitHubAccount,
  IssueItem,
  PullRequestItem,
  TriageAction
} from '../../../../shared/github-attention-api'

const REASONS: Record<AttentionReason, { label: string; Icon: LucideIcon; tone: string }> = {
  'changes-requested': { label: 'Changes requested', Icon: FileDiff, tone: 'text-error' },
  'new-reply': { label: 'New reply', Icon: MessageSquareReply, tone: 'text-link' },
  'new-issue': { label: 'New issue', Icon: CircleDot, tone: 'text-link' },
  'recent-issue': { label: 'Recent issue', Icon: CircleDot, tone: 'text-muted-foreground' },
  'checks-failing': { label: 'Checks failing', Icon: CircleX, tone: 'text-error' },
  conflicts: { label: 'Merge conflicts', Icon: GitMerge, tone: 'text-warning' },
  'checks-running': { label: 'Checks running', Icon: CircleDashed, tone: 'text-muted-foreground' },
  approved: { label: 'Approved', Icon: CircleCheck, tone: 'text-success' },
  'awaiting-review': {
    label: 'Awaiting review',
    Icon: GitPullRequest,
    tone: 'text-muted-foreground'
  },
  draft: { label: 'Draft', Icon: GitPullRequestDraft, tone: 'text-muted-foreground' }
}

/** How a reason reads in words, as the row names it. */
export const reasonLabel = (reason: AttentionReason): string => REASONS[reason].label

const DAY = 24 * 60 * 60_000

/** A response's text as one plain line: no quoted replies, code blocks, markup or links' targets. */
export function plainLine(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join(' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_`#~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const actorName = (response: AttentionResponse): string =>
  response.actor.kind === 'self'
    ? 'You'
    : response.actor.kind === 'bot'
      ? `${response.actor.login} (bot)`
      : `@${response.actor.login}`

/** What the response says in a line: its text, or its verdict when it has none. */
function responseLine(response: AttentionResponse): string {
  const text = plainLine(response.body)
  const verdict =
    response.verdict === 'approved'
      ? 'Approved'
      : response.verdict === 'changes-requested'
        ? 'Requested changes'
        : response.source === 'inline'
          ? 'Commented on the code'
          : 'Commented'
  return `${actorName(response)} · ${text === '' ? verdict : text}`
}

function checksLine(item: PullRequestItem): string {
  const { checks } = item
  if (checks.state === 'none') return 'No checks'
  if (checks.state === 'running') return 'Checks running'
  if (checks.state === 'passing') return `${countedNoun(checks.total, 'check')} passing`
  if (checks.failing.length === 0) return 'Checks failing'
  const names = checks.failing.slice(0, 2).join(', ')
  const more = checks.failing.length > 2 ? ` and ${checks.failing.length - 2} more` : ''
  // Only the first checks are read: more of the rest may fail too.
  return `${checks.partial ? 'At least ' : ''}${checks.failing.length} of ${checks.total} failing: ${names}${more}`
}

/** An issue's second line: who opened it, how many comments, and how it begins. */
function issueLine(item: IssueItem): string {
  const opener = item.author === null ? 'A deleted account' : `@${item.author}`
  const start = plainLine(item.excerpt)
  return [
    item.confirmed ? null : 'Not confirmed by the latest read',
    `${opener} · ${countedNoun(item.comments, 'comment')}`,
    start === '' ? null : start
  ]
    .filter((part) => part !== null)
    .join(' · ')
}

/** The row's second line: the update it is there for, else its latest, else where it stands. */
function summaryLine(item: AttentionItem): string {
  if (item.kind === 'issue') return issueLine(item)
  if (item.reason === 'checks-failing') return checksLine(item)
  if (item.reason === 'conflicts') return 'Conflicts with the base branch'
  if (item.quote !== null) return responseLine(item.quote)
  if (item.reason === 'changes-requested')
    return item.changesRequestedBy.length === 0
      ? 'Changes requested; who asked is on GitHub'
      : `Changes requested by ${item.changesRequestedBy.map((login) => `@${login}`).join(', ')}`
  if (item.reason === 'approved')
    return `Approved by ${item.approvedBy.map((login) => `@${login}`).join(', ')}`
  return `${item.draft ? 'Draft · ' : ''}No responses yet · ${checksLine(item)}`
}

type RowProps = {
  account: GitHubAccount
  item: AttentionItem
  quiet: boolean
  setAside: boolean
  selected: boolean
  expanded: boolean
  now: number
  /** Focus reached the row or its details: the arrow keys go on from it. */
  onSelect: () => void
  onToggle: () => void
  onTriage: (action: TriageAction) => void
  /** Leaves the item out of Attention, whatever activity it has, until restored. */
  onIgnore: () => void
  /** A change is waiting for main: no other can start. */
  pending: boolean
}

type RowAction = {
  label: string
  Icon: LucideIcon
  run: () => void
  disabled: boolean
  /** Separated from the actions before it. */
  apart?: boolean
}

/** What the row's menus offer: the same with a click on ⋯ or a right-click. */
function rowActions(
  item: AttentionItem,
  setAside: boolean,
  pending: boolean,
  onTriage: (action: TriageAction) => void,
  onIgnore: () => void
): RowAction[] {
  const kind = item.kind === 'issue' ? 'issue' : 'pull request'
  return [
    ...(setAside
      ? [{ label: 'Return to queue', Icon: Undo2, run: () => onTriage('clear'), disabled: pending }]
      : [
          { label: 'Reviewed', Icon: Check, run: () => onTriage('reviewed'), disabled: pending },
          {
            label: 'Snooze until tomorrow',
            Icon: Clock,
            run: () => onTriage('snooze-tomorrow'),
            disabled: pending
          },
          {
            label: 'Snooze for a week',
            Icon: Clock,
            run: () => onTriage('snooze-week'),
            disabled: pending
          }
        ]),
    {
      label: `Ignore this ${kind}`,
      Icon: EyeOff,
      run: onIgnore,
      // Read before ids were kept: a refresh tells which item it is.
      disabled: pending || item.id === null,
      apart: true
    },
    {
      label: 'Open on GitHub',
      Icon: ExternalLink,
      run: () =>
        void window.desktop
          .openWebLink(item.url)
          .catch(() => console.error('Opening the link failed.')),
      disabled: false,
      apart: true
    }
  ]
}

/** Whether an agent can be launched for it: not for an issue the latest read didn't see. */
const launchable = (item: AttentionItem): boolean => item.kind === 'pull-request' || item.confirmed

/** Why Ignore differs from Reviewed and Snooze, as the menus say it. */
function ignoreHint(item: AttentionItem): string {
  return item.id === null
    ? 'Refresh to ignore it: it was read by an earlier version of the app.'
    : 'Ignored stays out of Attention after new activity, until restored. Reviewed and Snooze come back when something changes.'
}

/** One pull request or issue of the queue, and its details below it when expanded. */
export const AttentionRow = forwardRef<HTMLButtonElement, RowProps>(function AttentionRow(
  {
    account,
    item,
    quiet,
    setAside,
    selected,
    expanded,
    now,
    onSelect,
    onToggle,
    onTriage,
    onIgnore,
    pending
  },
  ref
) {
  const actions = rowActions(item, setAside, pending, onTriage, onIgnore)
  const linkedCount = useLinkedTerminals({
    account,
    subject: { kind: item.kind, key: item.key, id: item.id }
  }).length
  const days = Math.floor((now - Date.parse(item.activityAt)) / DAY)
  const { label, Icon, tone } =
    item.kind === 'issue' && item.workflow === 'uncertain'
      ? { label: 'May be a task', Icon: CircleHelp, tone: 'text-warning' }
      : item.kind === 'issue' && !item.confirmed
        ? // Not claimed new: the latest read didn't see it.
          { label: 'Unconfirmed issue', Icon: CircleDot, tone: 'text-muted-foreground' }
        : quiet
          ? { label: `Quiet for ${days} days`, Icon: Clock, tone: 'text-muted-foreground' }
          : REASONS[item.reason]
  const detailsId = `attention-details-${item.key}`
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <li className="border-b border-separator last:border-b-0" onFocus={onSelect}>
      <div className="flex items-center">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button
              ref={ref}
              type="button"
              data-key={item.key}
              aria-expanded={expanded}
              aria-controls={expanded ? detailsId : undefined}
              aria-current={selected || undefined}
              onClick={onToggle}
              className={cn(
                'grid w-full min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-component px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @3xl:grid-cols-[13rem_minmax(0,1fr)_14rem_3rem_auto]',
                selected ? 'bg-selection-inactive' : 'hover:bg-row-hover'
              )}
            >
              <span className={cn('flex min-w-0 items-center gap-2', tone)}>
                <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                <span className="truncate @max-3xl:hidden">{label}</span>
              </span>
              <span className="min-w-0">
                <span className="type-section-title line-clamp-2 @3xl:block @3xl:truncate">
                  {item.title}
                </span>
                <span className="type-description flex min-w-0 flex-wrap gap-x-1 whitespace-nowrap @3xl:hidden">
                  <span className="max-w-full truncate">{item.repository}</span>
                  <span>
                    #{item.number} · <span className={tone}>{label}</span>
                  </span>
                </span>
                <span className="type-description block truncate">{summaryLine(item)}</span>
              </span>
              <span className="type-description hidden min-w-0 gap-1 whitespace-nowrap @3xl:flex">
                <span className="truncate">{item.repository}</span>
                <span className="shrink-0">#{item.number}</span>
              </span>
              <span className="type-description text-right @max-3xl:hidden">
                {elapsedSince(Date.parse(item.activityAt), now)}
              </span>
              <span className="flex items-center gap-2">
                {!expanded && linkedCount > 0 ? (
                  <span
                    role="img"
                    aria-label={
                      linkedCount === 1 ? '1 linked terminal' : `${linkedCount} linked terminals`
                    }
                    title={
                      linkedCount === 1 ? '1 linked terminal' : `${linkedCount} linked terminals`
                    }
                    className="inline-flex shrink-0 items-center gap-0.5 text-link"
                  >
                    <SquareTerminal className="size-3.5" strokeWidth={1.75} aria-hidden />
                    {linkedCount > 1 ? (
                      <span aria-hidden className="type-hint text-link tabular-nums">
                        {linkedCount}
                      </span>
                    ) : null}
                  </span>
                ) : null}
                <span className="type-hint @3xl:hidden">
                  {elapsedSince(Date.parse(item.activityAt), now)}
                </span>
                <Chevron className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
              </span>
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            {actions.map(({ label: action, Icon: ActionIcon, run, disabled, apart }) => (
              <Fragment key={action}>
                {apart ? <ContextMenuSeparator /> : null}
                <ContextMenuItem disabled={disabled} onSelect={run}>
                  <ActionIcon aria-hidden />
                  {action}
                </ContextMenuItem>
              </Fragment>
            ))}
            <LaunchAgentSubmenu
              launchable={launchable(item)}
              account={account}
              repository={item.repository}
              subject={{ kind: item.kind, key: item.key, id: item.id }}
            />
            <p className="type-hint max-w-64 px-2 py-1.5">{ignoreHint(item)}</p>
          </ContextMenuContent>
        </ContextMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`More actions for ${item.title}`}
              className="shrink-0"
            >
              <EllipsisVertical aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {actions.map(({ label: action, Icon: ActionIcon, run, disabled, apart }) => (
              <Fragment key={action}>
                {apart ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem disabled={disabled} onSelect={run}>
                  <ActionIcon aria-hidden />
                  {action}
                </DropdownMenuItem>
              </Fragment>
            ))}
            <LaunchAgentSubmenu
              launchable={launchable(item)}
              dropdown
              account={account}
              repository={item.repository}
              subject={{ kind: item.kind, key: item.key, id: item.id }}
            />
            <DropdownMenuLabel className="type-hint max-w-64">{ignoreHint(item)}</DropdownMenuLabel>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded ? (
        item.kind === 'issue' ? (
          <IssueDetailsView
            id={detailsId}
            account={account}
            item={item}
            setAside={setAside}
            now={now}
            onTriage={onTriage}
          />
        ) : (
          <AttentionDetails
            id={detailsId}
            account={account}
            item={item}
            setAside={setAside}
            now={now}
            onTriage={onTriage}
          />
        )
      ) : null}
    </li>
  )
})

const ACTIONS: Record<AttentionResponse['source'], string> = {
  comment: 'commented',
  review: 'reviewed',
  inline: 'commented on the code'
}

export function ResponseView({
  response,
  now
}: {
  response: AttentionResponse
  now: number
}): React.JSX.Element {
  const action =
    response.verdict === 'approved'
      ? 'approved'
      : response.verdict === 'changes-requested'
        ? 'requested changes'
        : ACTIONS[response.source]
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="type-description">
        <span className="text-foreground">{actorName(response)}</span> · {action} ·{' '}
        {agoText(Date.parse(response.at), now)}
      </p>
      {response.body.trim() === '' ? null : <NotificationMarkdown text={response.body} />}
    </div>
  )
}

function AttentionDetails({
  id,
  account,
  item,
  setAside,
  now,
  onTriage
}: {
  id: string
  account: GitHubAccount
  item: PullRequestItem
  setAside: boolean
  now: number
  onTriage: (action: TriageAction) => void
}): React.JSX.Element {
  // The update the row is there for comes first; the rest, newest first, on request.
  const lead = item.quote ?? item.responses.at(-1) ?? null
  const earlier = item.responses.filter((response) => response.id !== lead?.id).toReversed()
  return (
    <section
      id={id}
      aria-label={`Details of ${item.title}`}
      className="mx-3 mb-3 flex flex-col gap-3 rounded-component border border-separator px-4 py-3"
    >
      <p className="type-description">
        {item.host}/{item.repository} #{item.number}
        {item.draft ? ' · Draft' : ''} · {checksLine(item)} ·{' '}
        {item.mergeable === 'conflicting'
          ? 'Conflicts with the base branch'
          : item.mergeable === 'clean'
            ? 'No conflicts'
            : 'GitHub hasn’t worked out conflicts yet'}
        {item.approvedBy.length > 0
          ? ` · Approved by ${item.approvedBy.map((login) => `@${login}`).join(', ')}`
          : ''}
        {item.changesRequestedBy.length > 0
          ? ` · Changes requested by ${item.changesRequestedBy.map((login) => `@${login}`).join(', ')}`
          : ''}
        {item.reviewsPartial ? ' · Not every reviewer’s latest review was read' : ''}
      </p>
      {lead === null ? (
        <p className="type-description">No comments or reviews yet.</p>
      ) : (
        <ResponseView response={lead} now={now} />
      )}
      {earlier.length > 0 ? (
        <details className="type-description">
          <summary className="cursor-default rounded-component focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {countedNoun(earlier.length, 'other response')}
            {item.responsesPartial ? '; earlier ones are on GitHub' : ''}
          </summary>
          <ol aria-label="Other responses" className="mt-2 flex flex-col gap-3">
            {earlier.map((response) => (
              <li key={response.id}>
                <ResponseView response={response} now={now} />
              </li>
            ))}
          </ol>
        </details>
      ) : item.responsesPartial ? (
        <p className="type-hint">Earlier responses are on GitHub.</p>
      ) : null}
      <DetailActions account={account} item={item} setAside={setAside} onTriage={onTriage} />
    </section>
  )
}

/** Launch agent, Open on GitHub, and Reviewed or Snooze, or Return to queue for one set aside. */
function DetailActions({
  account,
  item,
  setAside,
  onTriage
}: {
  account: GitHubAccount
  item: AttentionItem
  setAside: boolean
  onTriage: (action: TriageAction) => void
}): React.JSX.Element {
  const pending = useGitHubAttentionStore((state) => state.pending)
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <LaunchAgentButton
        launchable={launchable(item)}
        size="sm"
        variant="outline"
        account={account}
        repository={item.repository}
        subject={{ kind: item.kind, key: item.key, id: item.id }}
      />
      <Button
        size="sm"
        onClick={() =>
          void window.desktop
            .openWebLink(item.url)
            .catch(() => console.error('Opening the link failed.'))
        }
      >
        {item.kind === 'issue' ? 'Open issue' : 'Open PR'}
        <ExternalLink aria-hidden />
      </Button>
      {setAside ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => onTriage('clear')}>
          Return to queue
        </Button>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => onTriage('reviewed')}
          >
            Reviewed
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={pending}>
                Snooze
                <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onTriage('snooze-tomorrow')}>
                Until tomorrow
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onTriage('snooze-week')}>
                For a week
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  )
}

/**
 * An incoming issue's details: the excerpt read with the queue at once, then its whole body and
 * latest comments, read for this issue alone when it opens.
 */
function IssueDetailsView({
  id,
  account,
  item,
  setAside,
  now,
  onTriage
}: {
  id: string
  account: GitHubAccount
  item: IssueItem
  setAside: boolean
  now: number
  onTriage: (action: TriageAction) => void
}): React.JSX.Element {
  const details = useGitHubAttentionStore((state) => state.details[detailsKey(account, item.key)])
  const readDetails = useGitHubAttentionStore((state) => state.readDetails)
  // Each view applied drops the details: they are read again, as they may be gone or changed.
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
      <p className="type-description">
        {item.host}/{item.repository} #{item.number} · Opened by{' '}
        {item.author === null ? 'a deleted account' : `@${item.author}`}{' '}
        {agoText(Date.parse(item.createdAt), now)} · {countedNoun(item.comments, 'comment')}
        {item.confirmed
          ? ''
          : ' · Not confirmed by the latest read: it may be closed or a task now'}
      </p>
      {item.workflow === 'uncertain' ? (
        <p className="type-description text-warning">
          This may be a workflow task: its repository’s fields couldn’t tell, and no workspace
          project or Tasks project names its workflow field for sure.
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
      <DetailActions account={account} item={item} setAside={setAside} onTriage={onTriage} />
    </section>
  )
}
