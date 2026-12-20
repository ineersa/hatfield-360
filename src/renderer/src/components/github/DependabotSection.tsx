import { ChevronDown, ChevronRight, Clock, ExternalLink, Lock, ShieldAlert } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { countedNoun } from '@/lib/counted-noun'
import { agoText } from '@/lib/elapsed-time'
import { useDependabotStore } from '@/state/dependabot-store'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import { LaunchAgentButton } from './LaunchAgent'
import { Notice } from './Notice'
import { onRowListKeyDown } from './row-list-keys'
import type {
  DependabotAlert,
  DependabotCoverage,
  DependabotSeverity,
  DependabotSource
} from '../../../../shared/dependabot-api'
import {
  confirmedZero,
  coverageTally,
  dependabotPhase,
  liveUndo,
  manifestText,
  openPackages,
  statedText,
  visibleDependabot,
  dependabotGroups,
  ecosystemLabel,
  type OwnedListing,
  type PackageGroup,
  patchesListed,
  patchRanges,
  pressing,
  type RepositoryGroup,
  severityCounts
} from '../../../../shared/dependabot-groups'

export const SEVERITY: Record<DependabotSeverity, { label: string; tone: string }> = {
  critical: { label: 'Critical', tone: 'text-error' },
  high: { label: 'High', tone: 'text-warning' },
  moderate: { label: 'Moderate', tone: 'text-info' },
  low: { label: 'Low', tone: 'text-muted-foreground' }
}

export const COVERAGE: Record<DependabotCoverage, string> = {
  checked: 'Checked',
  partial: 'Partly read',
  'not-enabled': 'Not enabled',
  'no-access': 'No access',
  unavailable: 'Unavailable',
  skipped: 'Skipped: past the most a refresh reads',
  unread: 'Not read yet'
}

const SNOOZE_NOTE = 'Snoozed until tomorrow on this machine, or until the app quits'

const repositoryCount = (count: number): string =>
  `${count} ${count === 1 ? 'repository' : 'repositories'}`

type Gap = Exclude<DependabotCoverage, 'checked'>

/** Each reason a scope's answer is incomplete, short for the heading. */
const GAP_SHORT: Record<Gap, (count: number, reading: boolean) => string> = {
  partial: (count) => `${repositoryCount(count)} partly read`,
  'not-enabled': (count) => `${repositoryCount(count)} with alerts off`,
  'no-access': (count) => `${repositoryCount(count)} without access`,
  unavailable: (count) => `${repositoryCount(count)} unavailable`,
  skipped: (count) => `${repositoryCount(count)} skipped`,
  unread: (count, reading) =>
    reading ? `reading ${repositoryCount(count)}` : `${repositoryCount(count)} not read yet`
}

/** Each reason a scope's answer is incomplete, with what can be done about it. */
const GAP_NOTE: Record<Gap, (count: number, reading: boolean) => string> = {
  partial: (count) => `${repositoryCount(count)} partly read: more alerts may be open on GitHub.`,
  'not-enabled': (count) =>
    `Dependabot alerts are off on GitHub for ${repositoryCount(count)}, so nothing was checked there.`,
  'no-access': (count) =>
    `GitHub refused this account the alerts of ${repositoryCount(count)}: check its access on GitHub.`,
  unavailable: (count) => `${repositoryCount(count)} couldn’t be read: Refresh to try again.`,
  skipped: (count) =>
    `${repositoryCount(count)} past the most a refresh reads: review them under Manage repositories.`,
  unread: (count, reading) =>
    reading
      ? `Reading ${repositoryCount(count)}…`
      : `${repositoryCount(count)} not read yet: Refresh to read.`
}

/** A coverage list row's next step, after its state. */
const COVERAGE_NEXT: Record<Gap, (reading: boolean) => string> = {
  partial: () => 'more may be open on GitHub',
  'not-enabled': () => 'alerts are off on GitHub',
  'no-access': () => 'check this account’s access on GitHub',
  unavailable: () => 'Refresh to try again',
  skipped: () => 'review Manage repositories',
  unread: (reading) => (reading ? 'reading…' : 'Refresh to read')
}

/** Why the scope may hold owned repositories none of whose alerts is tracked. */
const LISTING: Record<Exclude<OwnedListing, 'done'>, { short: string; note: string }> = {
  running: {
    short: 'listing owned repositories',
    note: 'Still listing the repositories you own: more may be tracked once it ends.'
  },
  failed: {
    short: 'owned repositories not listed',
    note: 'The repositories you own couldn’t be listed: Refresh to try again.'
  },
  capped: {
    short: 'not every owned repository listed',
    note: 'Only your most recently updated repositories are listed, as Manage repositories says.'
  }
}

/** The scope's gaps; repositories main hasn't answered for yet count as not read. */
function gapsOf(
  groups: readonly RepositoryGroup[],
  unanswered: number
): { coverage: Gap; count: number }[] {
  const gaps = coverageTally(groups).flatMap(({ coverage, count }) =>
    coverage === 'checked' ? [] : [{ coverage, count }]
  )
  if (unanswered === 0) return gaps
  const unread = gaps.find((each) => each.coverage === 'unread')
  return unread === undefined
    ? [...gaps, { coverage: 'unread', count: unanswered }]
    : gaps.map((each) => (each === unread ? { ...each, count: each.count + unanswered } : each))
}

/** The Dependabot sources this opening shows: only of the accounts the queue confirms now. */
export function useDependabotSources(): DependabotSource[] {
  const attention = useGitHubAttentionStore((state) => state.view)
  const view = useDependabotStore((state) => state.view)
  if (attention?.status !== 'ready' || view?.status !== 'ready') return []
  return visibleDependabot(view.sources, attention.sources)
}

const alertsOf = (packages: readonly PackageGroup[]): number =>
  packages.reduce((sum, each) => sum + each.alerts.length, 0)

/**
 * Moves focus to the row a snooze or Undo named, once it has rendered. Gone or disabled (folded, or
 * a search left nothing): to Undo, else the first row, heading or control that can take it.
 */
function useSnoozeFocus(list: React.RefObject<HTMLDivElement | null>): void {
  const focus = useDependabotStore((state) => state.focus)
  useEffect(() => {
    if (focus === null) return
    const enabled = (selector: string): HTMLElement[] => [
      ...(list.current?.querySelectorAll<HTMLElement>(`${selector}:not(:disabled)`) ?? [])
    ]
    const target =
      enabled('[data-dependabot-focus]').find(
        (element) => element.dataset['dependabotFocus'] === focus
      ) ??
      enabled('[data-dependabot-undo]')[0] ??
      enabled('[data-dependabot-focus]')[0] ??
      enabled('button')[0]
    target?.focus()
    useDependabotStore.getState().focused()
  }, [focus, list])
}

function Alert({ alert }: { alert: DependabotAlert }): React.JSX.Element {
  const severity = SEVERITY[alert.severity]
  return (
    <li className="flex flex-col gap-1 border-t border-separator py-2 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={cn('type-hint', severity.tone)}>{severity.label}</span>
        <span className="min-w-0 flex-1 truncate">{alert.summary || alert.advisory}</span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            void window.desktop
              .openWebLink(alert.url)
              .catch(() => console.error('Opening the link failed.'))
          }
        >
          View on GitHub
          <ExternalLink aria-hidden />
        </Button>
      </div>
      <p className="type-hint break-words">
        {[
          `Alert #${alert.number}`,
          alert.advisory,
          alert.vulnerableRange !== null
            ? `Vulnerable: ${alert.vulnerableRange}`
            : alert.unshown.includes('vulnerableRange')
              ? 'Vulnerable range not shown'
              : null,
          alert.firstPatched !== null
            ? `First patched: ${alert.firstPatched}`
            : alert.unshown.includes('firstPatched')
              ? 'Patched version listed, not shown'
              : 'No patched version listed',
          alert.manifest ?? (alert.unshown.includes('manifest') ? 'Manifest not shown' : null),
          alert.scope === null ? null : alert.scope === 'runtime' ? 'Runtime' : 'Development',
          alert.relationship === null
            ? null
            : alert.relationship === 'direct'
              ? 'Direct dependency'
              : 'Transitive dependency'
        ]
          .filter((part) => part !== null)
          .join(' · ')}
      </p>
    </li>
  )
}

function PackageRow({
  group,
  pkg,
  next
}: {
  group: RepositoryGroup
  pkg: PackageGroup
  /** Where focus goes once it is snoozed. */
  next: string
}): React.JSX.Element {
  const expanded = useDependabotStore((state) => state.expandedPackage === pkg.id)
  const store = useDependabotStore.getState
  const severity = SEVERITY[pkg.severity]
  const listed = patchesListed(pkg)
  const relationship = statedText(
    pkg,
    (each) => each.relationship,
    (value) => (value === 'direct' ? 'Direct' : 'Transitive'),
    'Direct and transitive',
    'Directness not stated'
  )
  const manifest = manifestText(pkg)
  const scope = statedText(
    pkg,
    (each) => each.scope,
    (value) => (value === 'runtime' ? 'Runtime' : 'Development'),
    'Runtime and development',
    null
  )
  const Chevron = expanded ? ChevronDown : ChevronRight
  const label = `${pkg.package} in ${group.repository}`
  return (
    <li data-row className="border-t border-separator first:border-t-0">
      <button
        type="button"
        data-row-header="package"
        data-dependabot-focus={pkg.id}
        aria-expanded={expanded}
        onClick={() => store().setExpandedPackage(expanded ? null : pkg.id)}
        className="grid w-full grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-component px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @3xl:grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,14rem)_minmax(0,9rem)_auto]"
      >
        <span className={cn('type-description', severity.tone)}>{severity.label}</span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{pkg.package}</span>
          <span className="type-hint truncate">
            {ecosystemLabel(pkg.ecosystem)} · {countedNoun(pkg.alerts.length, 'alert')}
            {pkg.snoozed.length > 0 ? ` · ${pkg.snoozed.length} snoozed` : ''}
          </span>
        </span>
        <span className="type-description col-start-2 @3xl:col-start-auto">
          {listed === 0
            ? 'No patch listed'
            : listed === pkg.alerts.length
              ? pkg.alerts.length === 1
                ? 'Patch listed'
                : `Patch listed for each alert`
              : `Patch listed for ${listed} of ${pkg.alerts.length} alerts`}
        </span>
        <span className="type-hint col-start-2 @3xl:col-start-auto">{relationship}</span>
        <Chevron
          className="col-start-3 row-start-1 size-4 text-muted-foreground @3xl:col-start-auto"
          strokeWidth={1.75}
          aria-hidden
        />
      </button>
      {expanded ? (
        <div className="mx-3 mb-3 flex flex-col gap-2 rounded-component border border-separator px-4 py-3">
          {/* What can be done comes first: a package's advisories can be a long list. */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void store().snooze(
                  group.account,
                  group.repository,
                  pkg.id,
                  label,
                  pkg.alerts,
                  'snooze',
                  next
                )
              }
            >
              <Clock aria-hidden />
              Snooze until tomorrow
            </Button>
          </div>
          <PatchRanges pkg={pkg} />
          <p className="type-hint break-words">
            {[
              ecosystemLabel(pkg.ecosystem),
              manifest,
              scope,
              'Versions are the advisories’, not the version installed'
            ]
              .filter((part) => part !== null)
              .join(' · ')}
          </p>
          <ol aria-label={`Alerts for ${pkg.package}`} className="flex flex-col">
            {pkg.alerts.map((alert) => (
              <Alert key={alert.number} alert={alert} />
            ))}
          </ol>
          {pkg.snoozed.length > 0 ? (
            <p className="type-hint flex flex-wrap items-center gap-x-2">
              <span className="min-w-0 flex-1">
                {countedNoun(pkg.snoozed.length, 'alert')} of it snoozed until tomorrow.
              </span>
              <Button
                size="xs"
                variant="ghost"
                className="ml-auto"
                onClick={() =>
                  void store().snooze(
                    group.account,
                    group.repository,
                    pkg.id,
                    label,
                    pkg.snoozed,
                    'restore',
                    pkg.id
                  )
                }
              >
                Restore
              </Button>
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/**
 * Each vulnerable range the package's advisories state, with what they list as patched for it:
 * never one version as fixing them all, as installed, or as compatible.
 */
function PatchRanges({ pkg }: { pkg: PackageGroup }): React.JSX.Element {
  return (
    <ul aria-label={`Fixes listed for ${pkg.package}`} className="type-description flex flex-col">
      {patchRanges(pkg).map(({ range, rangeUnshown, alerts, patched, patchUnshown, unpatched }) => {
        const listed = alerts - patchUnshown - unpatched
        const parts = [
          { count: listed, text: `first patched ${patched.join(', ')}` },
          { count: patchUnshown, text: 'patch listed, not shown' },
          { count: unpatched, text: 'no patch listed' }
        ].filter((part) => part.count > 0)
        return (
          <li
            key={range === null ? (rangeUnshown ? 'unshown' : 'none') : `range ${range}`}
            className="break-words"
          >
            {range !== null
              ? `Affected ${range}`
              : rangeUnshown
                ? 'Range not shown'
                : 'Range not stated'}{' '}
            ·{' '}
            {parts
              .map(({ count, text }) =>
                parts.length > 1 ? `${text} for ${countedNoun(count, 'alert')}` : text
              )
              .join('; ')}
            <span className="type-hint"> · {countedNoun(alerts, 'alert')}</span>
          </li>
        )
      })}
    </ul>
  )
}

function RepositoryRow({
  group,
  searching,
  multipleHosts
}: {
  group: RepositoryGroup
  searching: boolean
  multipleHosts: boolean
}): React.JSX.Element {
  const key = group.key.toLowerCase()
  const expanded = useDependabotStore((state) => searching || state.expanded[key] === true)
  const lower = useDependabotStore((state) => searching || state.lower[key] === true)
  const store = useDependabotStore.getState
  const top = group.packages[0]
  const tone = top === undefined ? 'text-muted-foreground' : SEVERITY[top.severity].tone
  const shownAlerts = alertsOf(group.packages)
  const listed = group.packages.filter((each) => patchesListed(each) > 0).length
  const folded = group.packages.filter((each) => !pressing(each.severity))
  const shown = lower ? group.packages : group.packages.filter((each) => pressing(each.severity))
  const Chevron = expanded ? ChevronDown : ChevronRight
  const name = multipleHosts ? group.key : group.repository
  return (
    <li data-row className="border-b border-separator last:border-b-0">
      <button
        type="button"
        data-row-header="repository"
        data-dependabot-focus={key}
        aria-expanded={expanded}
        disabled={searching}
        onClick={() => store().toggleRepository(key)}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-component px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @3xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,16rem)_minmax(0,12rem)_auto]"
      >
        <ShieldAlert className={cn('size-4 shrink-0', tone)} strokeWidth={1.75} aria-hidden />
        <span className="flex min-w-0 flex-col">
          <span className="type-section-title truncate">{name}</span>
          <span className="type-hint truncate">
            {countedNoun(group.packages.length, 'package')} · {countedNoun(shownAlerts, 'alert')}
            {group.coverage === 'partial'
              ? group.total === null
                ? ' · partly read'
                : ` · ${group.total} open on GitHub, not all shown`
              : ''}
          </span>
        </span>
        <span className="type-description col-start-2 flex flex-wrap gap-x-2 @3xl:col-start-auto">
          {severityCounts(group.packages).length === 0 ? (
            <span className="text-muted-foreground">No package shown</span>
          ) : (
            <>
              <span className="text-muted-foreground">Packages:</span>
              {severityCounts(group.packages).map(({ severity, count }) => (
                <span key={severity} className={SEVERITY[severity].tone}>
                  {count} {severity}
                </span>
              ))}
            </>
          )}
        </span>
        <span className="type-hint col-start-2 @3xl:col-start-auto @3xl:text-right">
          {listed === 0
            ? 'No patches listed'
            : `${listed} of ${countedNoun(group.packages.length, 'package')} with a patch listed`}
        </span>
        <Chevron
          className="col-start-3 row-start-1 size-4 text-muted-foreground @3xl:col-start-auto"
          strokeWidth={1.75}
          aria-hidden
        />
      </button>
      {expanded ? (
        <div className="mb-2 ml-6 flex flex-col">
          <LaunchAgentButton
            launchable={group.total !== null && group.total > 0}
            size="xs"
            variant="ghost"
            className="self-start"
            account={group.account}
            repository={group.repository}
            subject={{ kind: 'security', repository: group.repository, id: group.id }}
          />
          {group.coverage === 'partial' ? (
            <p className="type-hint px-3 py-1 text-warning">
              Not every open alert of this repository could be read: more may be on GitHub.
            </p>
          ) : null}
          <ul aria-label={`Packages in ${group.repository}`}>
            {shown.map((pkg, index) => (
              <PackageRow
                key={pkg.id}
                group={group}
                pkg={pkg}
                next={shown[index + 1]?.id ?? shown[index - 1]?.id ?? key}
              />
            ))}
          </ul>
          {folded.length > 0 && !searching ? (
            <Button
              size="xs"
              variant="ghost"
              className="self-start"
              aria-expanded={lower}
              onClick={() => store().toggleLower(key)}
            >
              {lower ? 'Hide' : 'Show'} {folded.length} moderate or low{' '}
              {folded.length === 1 ? 'package' : 'packages'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/** Which repositories in scope were read, and what each read found. */
function Coverage({
  sources,
  groups,
  shown,
  multipleHosts,
  reading,
  unanswered,
  listing,
  none,
  now
}: {
  sources: readonly DependabotSource[]
  groups: readonly RepositoryGroup[]
  /** Keys of the repositories listed above, where their own rows reach a linked terminal. */
  shown: ReadonlySet<string>
  multipleHosts: boolean
  /** A read runs for repositories in scope not read yet. */
  reading: boolean
  /** Tracked in scope, not in main's answer yet. */
  unanswered: number
  listing: OwnedListing
  /** What the count says while nothing in scope is tracked. */
  none: string
  now: number
}): React.JSX.Element {
  const open = useDependabotStore((state) => state.coverageOpen)
  const store = useDependabotStore.getState
  const checked = groups.filter((each) => each.coverage === 'checked').length
  const tracked = groups.length + unanswered
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="type-hint flex items-center gap-1.5">
          <Lock className="size-3.5" aria-hidden />
          Not included in Brief me
        </span>
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={open}
          onClick={() => store().toggleCoverage()}
        >
          {tracked === 0 ? none : `${checked} of ${repositoryCount(tracked)} checked`}
          <Chevron aria-hidden />
        </Button>
      </div>
      {open ? (
        <ul aria-label="Dependabot coverage" className="type-description flex flex-col px-3">
          {groups.map((each) => (
            <li key={each.key} className="flex flex-wrap gap-x-3">
              <span className="min-w-0 flex-1 truncate">
                {multipleHosts ? each.key : each.repository}
              </span>
              <span
                className={cn(
                  each.coverage === 'checked' ||
                    each.coverage === 'not-enabled' ||
                    (each.coverage === 'unread' && reading)
                    ? ''
                    : 'text-warning'
                )}
              >
                {COVERAGE[each.coverage]}
                {each.coverage === 'checked'
                  ? each.total === 0
                    ? ' · no open alerts'
                    : ` · ${countedNoun(each.total ?? 0, 'open alert')}`
                  : ` · ${COVERAGE_NEXT[each.coverage](reading)}`}
              </span>
              {/* Checked with no row above (no open alerts, or only snoozed ones): a terminal
                  linked to its alerts is reached here; nothing shows without one. */}
              {each.coverage === 'checked' && !shown.has(each.key) ? (
                <LaunchAgentButton
                  launchable={false}
                  size="xs"
                  account={each.account}
                  repository={each.repository}
                  subject={{ kind: 'security', repository: each.repository, id: each.id }}
                />
              ) : null}
            </li>
          ))}
          {unanswered > 0 ? (
            <li className="flex flex-wrap gap-x-3">
              <span className="min-w-0 flex-1 truncate">
                {repositoryCount(unanswered)} not in the latest read
              </span>
              <span className={reading ? '' : 'text-warning'}>
                {COVERAGE.unread} · {COVERAGE_NEXT.unread(reading)}
              </span>
            </li>
          ) : null}
          {listing === 'done' ? null : <li className="text-warning">{LISTING[listing].note}</li>}
          {sources.map((source) =>
            source.syncedAt === null ? null : (
              <li key={`${source.account.host} ${source.account.login}`} className="type-hint">
                {source.account.login} · read {agoText(Date.parse(source.syncedAt), now)}
              </li>
            )
          )}
        </ul>
      ) : null}
    </div>
  )
}

/**
 * Under All, one line leading to Security while its alerts need a look: packages with open alerts,
 * or repositories whose alerts aren't confirmed. Nothing of the alerts themselves is in the queue,
 * its search or its counts. Never shown for a confirmed zero, and never as all clear.
 */
export function SecurityLink(): React.JSX.Element | null {
  const attention = useGitHubAttentionStore((state) => state.view)
  const scope = useGitHubAttentionStore((state) => state.scope)
  const now = useGitHubAttentionStore((state) => state.now)
  const queueRefreshing = useGitHubAttentionStore((state) => state.refreshing)
  const view = useDependabotStore((state) => state.view)
  const refreshing = useDependabotStore((state) => state.refreshing)
  const asking = useDependabotStore((state) => state.asking)
  const error = useDependabotStore((state) => state.error)
  const sources = useDependabotSources()
  // gh couldn't say who is signed in for the alerts: said here, as the queue may not say it.
  const failed = error !== null || view?.status === 'failed'
  // gh missing or signed out: the queue's own notices say so.
  if (
    attention?.status !== 'ready' ||
    view?.status === 'no-gh' ||
    view?.status === 'signed-out' ||
    (!failed && sources.every((source) => source.syncedAt === null) && !refreshing)
  )
    return null
  const workspace = attention.workspaceRepositories
  const inScope = dependabotGroups(sources, scope, '', workspace, now)
  const { phase, unanswered, listing } = dependabotPhase(
    inScope,
    attention.sources,
    scope,
    workspace,
    queueRefreshing,
    refreshing || asking
  )
  const tracked = phase === 'read' || phase === 'reading'
  const gaps = tracked ? gapsOf(inScope, unanswered) : []
  const { open, snoozed, top } = openPackages(inScope)
  if (!failed && (!tracked || (open === 0 && gaps.length === 0 && listing === 'done'))) return null
  const summary = [
    failed ? 'alerts couldn’t be read' : null,
    open === 0 ? null : `${countedNoun(open, 'package')} with open alerts`,
    snoozed === 0 ? null : `${snoozed} snoozed`,
    ...gaps.map(({ coverage, count }) => GAP_SHORT[coverage](count, phase === 'reading')),
    !tracked || listing === 'done' ? null : LISTING[listing].short
  ]
    .filter((part) => part !== null)
    .join(' · ')
  return (
    <button
      type="button"
      onClick={() => {
        useDependabotStore.setState({ collapsed: false, focus: 'section' })
        useGitHubAttentionStore.getState().setSecurity()
      }}
      className="flex w-full min-w-0 items-center gap-3 rounded-component border border-separator px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <ShieldAlert
        className={cn(
          'size-4 shrink-0',
          failed || gaps.length > 0
            ? 'text-warning'
            : top === null
              ? 'text-muted-foreground'
              : SEVERITY[top].tone
        )}
        strokeWidth={1.75}
        aria-hidden
      />
      <span className="type-section-title">Security</span>
      <span className="type-hint min-w-0 flex-1 truncate">{summary}</span>
      <span className="type-hint hidden @lg:inline">Review</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  )
}

/**
 * Open Dependabot alerts of the tracked repositories, under Security: by repository, then
 * ecosystem and package, most severe first. Nothing here is briefed, posted or kept on disk.
 */
export function DependabotSection(): React.JSX.Element | null {
  const attention = useGitHubAttentionStore((state) => state.view)
  const scope = useGitHubAttentionStore((state) => state.scope)
  // Security's own search, never the queue's.
  const query = useGitHubAttentionStore((state) => state.securityQuery)
  const now = useGitHubAttentionStore((state) => state.now)
  const queueRefreshing = useGitHubAttentionStore((state) => state.refreshing)
  const view = useDependabotStore((state) => state.view)
  const refreshing = useDependabotStore((state) => state.refreshing)
  const asking = useDependabotStore((state) => state.asking)
  const error = useDependabotStore((state) => state.error)
  const notice = useDependabotStore((state) => state.notice)
  const undo = useDependabotStore((state) => state.undo)
  const collapsed = useDependabotStore((state) => state.collapsed)
  const snoozedOpen = useDependabotStore((state) => state.snoozedOpen)
  const store = useDependabotStore.getState
  const list = useRef<HTMLDivElement>(null)
  useSnoozeFocus(list)
  const sources = useDependabotSources()
  if (attention?.status !== 'ready') return null
  const workspace = attention.workspaceRepositories
  const searching = query.trim() !== ''
  const groups = dependabotGroups(sources, scope, query, workspace, now)
  const inScope = dependabotGroups(sources, scope, '', workspace, now)
  const listed = groups.filter((each) => each.packages.length > 0 || each.coverage === 'partial')
  const snoozedPackages = groups.flatMap((group) =>
    group.snoozedPackages.map((pkg) => ({ group, pkg }))
  )
  const packages = listed.reduce((sum, each) => sum + each.packages.length, 0)
  const alerts = listed.reduce((sum, each) => sum + alertsOf(each.packages), 0)
  const { phase, unanswered, listing, archived } = dependabotPhase(
    inScope,
    attention.sources,
    scope,
    workspace,
    queueRefreshing,
    refreshing || asking
  )
  const reading = phase === 'reading'
  const gaps = gapsOf(inScope, unanswered)
  // No open alerts only from a complete answer for every repository tracked, all of them listed.
  const zero = phase === 'read' && unanswered === 0 && listing === 'done' && confirmedZero(inScope)
  const checked = inScope.filter((each) => each.coverage === 'checked').length
  // Counts mean something only once a repository in scope was read, wholly or in part.
  const read = checked > 0 || inScope.some((each) => each.coverage === 'partial')
  const gapNotes = [
    ...gaps.map(({ coverage, count }) => GAP_NOTE[coverage](count, reading)),
    listing === 'done' ? null : LISTING[listing].note
  ]
    .filter((note) => note !== null)
    .join(' ')
  const repositoryScope = scope.kind === 'repository'
  // Nothing in scope is tracked: why, archived where the queue knows it, never a zero.
  const none =
    phase === 'discovering'
      ? { heading: 'listing owned repositories…', body: 'Listing the repositories you own…' }
      : phase === 'unlisted'
        ? {
            heading: 'owned repositories not listed',
            body: 'The repositories you own couldn’t be listed, so it isn’t known which are tracked here. Refresh to try again.'
          }
        : repositoryScope && archived > 0
          ? {
              heading: 'archived, not read',
              body: 'Archived: Dependabot alerts aren’t read for archived repositories.'
            }
          : repositoryScope
            ? {
                heading: 'not tracked',
                body: 'Not tracked: Dependabot alerts are read only for repositories tracked under Manage repositories.'
              }
            : {
                heading: 'no tracked repositories',
                body: [
                  'No repositories tracked under Manage repositories in this scope.',
                  archived > 0 ? `${repositoryCount(archived)} archived, not read.` : null,
                  listing === 'done' ? null : LISTING[listing].note
                ]
                  .filter((part) => part !== null)
                  .join(' ')
              }
  const snoozedAlerts = inScope.reduce(
    (sum, group) => sum + group.snoozedPackages.reduce((n, pkg) => n + pkg.snoozed.length, 0),
    0
  )
  // Undo only while what it would restore is still read, snoozed and shown for that account.
  const undoShown = undo !== null && liveUndo(undo, sources, now)
  const multipleHosts = new Set(sources.map((source) => source.account.host)).size > 1
  const open = searching || !collapsed
  const Chevron = open ? ChevronDown : ChevronRight
  // Main couldn't say whose alerts to read: that is said, never taken for no repositories.
  const unavailable =
    view?.status === 'no-gh'
      ? 'Dependabot alerts are read through gh, which isn’t on your shell’s PATH.'
      : view?.status === 'signed-out'
        ? 'gh isn’t signed in, so no Dependabot alerts were read.'
        : view?.status === 'failed'
          ? 'Dependabot alerts couldn’t be read: gh couldn’t say which account it is signed in to.'
          : null
  const tracked = phase === 'read' || phase === 'reading'
  const empty =
    error !== null && view === null
      ? 'No Dependabot alerts are shown until they are read again.'
      : view === null
        ? 'Reading Dependabot alerts…'
        : unavailable !== null
          ? unavailable
          : !tracked
            ? none.body
            : [
                searching
                  ? // No match only among alerts read: what isn't read yet follows.
                    read
                    ? `No alerts match “${query.trim()}” among those read.`
                    : null
                  : snoozedAlerts > 0
                    ? `No alerts shown: ${countedNoun(snoozedAlerts, 'alert')} snoozed until tomorrow, listed below.`
                    : checked > 0
                      ? `No open alerts in the ${repositoryCount(checked)} checked.`
                      : null,
                gapNotes
              ]
                .filter((part) => part !== null && part !== '')
                .join(' ') || 'Reading Dependabot alerts…'
  // The heading says the same as what it folds: never a zero it has no read for.
  const heading =
    unavailable !== null || (error !== null && view === null)
      ? 'unavailable'
      : view === null
        ? 'reading…'
        : !tracked
          ? none.heading
          : [
              !read
                ? null
                : zero
                  ? 'no open alerts'
                  : packages === 0 && alerts === 0
                    ? searching
                      ? 'no alerts match'
                      : 'no alerts shown'
                    : `${countedNoun(packages, 'package')} · ${countedNoun(alerts, 'alert')}${searching ? ' match' : ''}`,
              snoozedAlerts > 0 ? `${countedNoun(snoozedAlerts, 'alert')} snoozed` : null,
              ...gaps.map(({ coverage, count }) => GAP_SHORT[coverage](count, reading)),
              listing === 'done' ? null : LISTING[listing].short
            ]
              .filter((part) => part !== null)
              .join(' · ')
  return (
    <section
      aria-label="Dependabot"
      ref={list}
      className="flex flex-col gap-2"
      onKeyDown={onRowListKeyDown}
    >
      <h2>
        <button
          type="button"
          data-dependabot-focus="section"
          aria-expanded={open}
          disabled={searching}
          onClick={() => store().toggleCollapsed()}
          className="type-section-title flex items-center gap-1.5 rounded-component py-1 pr-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Chevron className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          Dependabot
          <span className="type-hint">{heading}</span>
          {refreshing ? (
            <Spinner className="size-3.5" aria-label="Reading Dependabot alerts" />
          ) : null}
        </button>
      </h2>
      {open ? (
        <>
          <Coverage
            sources={sources}
            groups={inScope}
            // Rows as they are without a search: a search never moves a link elsewhere.
            shown={
              new Set(
                inScope
                  .filter((each) => each.packages.length > 0 || each.coverage === 'partial')
                  .map((each) => each.key)
              )
            }
            multipleHosts={multipleHosts}
            reading={reading}
            unanswered={unanswered}
            listing={listing}
            none={`${none.heading.charAt(0).toUpperCase()}${none.heading.slice(1)}`}
            now={now}
          />
          {error === null ? null : (
            <Notice tone="error">
              <p>{error}</p>
            </Notice>
          )}
          {sources.map((source) =>
            source.problem === null ? null : (
              <Notice key={`${source.account.host} ${source.account.login}`} tone="warning">
                <p>
                  Reading Dependabot alerts for {source.account.login} on {source.account.host}{' '}
                  stopped:{' '}
                  {source.problem.kind === 'rate-limited'
                    ? 'GitHub’s rate limit is used up.'
                    : source.problem.kind === 'offline'
                      ? 'GitHub could not be reached.'
                      : source.problem.message}{' '}
                  Repositories it didn’t reach are unavailable.
                </p>
              </Notice>
            )
          )}
          {notice === null ? null : (
            <Notice tone="info">
              <p>{notice}</p>
            </Notice>
          )}
          {!undoShown ? null : (
            <div
              role="status"
              className="flex items-center gap-3 rounded-banner bg-hover px-3 py-1.5"
            >
              <p className="min-w-0 flex-1 truncate">
                {SNOOZE_NOTE}: {undo?.label}. The alert stays open on GitHub.
              </p>
              <Button
                size="xs"
                variant="outline"
                data-dependabot-undo
                onClick={() => void store().undoSnooze()}
              >
                Undo
              </Button>
            </div>
          )}
          {listed.length === 0 ? (
            <p className="type-description px-3 py-2">{empty}</p>
          ) : (
            <ul
              aria-label="Repositories with Dependabot alerts"
              className="border-t border-separator"
            >
              {listed.map((group) => (
                <RepositoryRow
                  key={group.key}
                  group={group}
                  searching={searching}
                  multipleHosts={multipleHosts}
                />
              ))}
            </ul>
          )}
          {listed.length > 0 && gapNotes !== '' ? (
            <p className="type-hint px-3">{gapNotes}</p>
          ) : null}
          {snoozedPackages.length > 0 ? (
            <div className="flex flex-col gap-1">
              <Button
                size="xs"
                variant="ghost"
                className="self-start"
                aria-expanded={snoozedOpen}
                onClick={() => store().toggleSnoozed()}
              >
                {snoozedOpen ? 'Hide' : 'Show'} snoozed (
                {countedNoun(snoozedPackages.length, 'package')})
              </Button>
              {snoozedOpen ? (
                <ul aria-label="Snoozed packages" className="flex flex-col px-3">
                  {snoozedPackages.map(({ group, pkg }) => (
                    <li key={pkg.id} className="flex flex-wrap items-center gap-x-3 py-1">
                      <span className={cn('type-hint', SEVERITY[pkg.severity].tone)}>
                        {SEVERITY[pkg.severity].label}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {pkg.package} · {multipleHosts ? group.key : group.repository} ·{' '}
                        {countedNoun(pkg.snoozed.length, 'alert')}
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void store().snooze(
                            group.account,
                            group.repository,
                            pkg.id,
                            `${pkg.package} in ${group.repository}`,
                            pkg.snoozed,
                            'restore',
                            pkg.id
                          )
                        }
                      >
                        Restore
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
