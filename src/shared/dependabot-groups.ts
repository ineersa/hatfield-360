import {
  DEPENDABOT_SEVERITIES,
  type DependabotAlert,
  type DependabotCoverage,
  type DependabotSeverity,
  type DependabotSnooze,
  type DependabotSource
} from './dependabot-api'
import { inWorkspace, type QueueScope } from './github-attention'
import type { AttentionSource, GitHubAccount } from './github-attention-api'
import { stoppedIn, trackedIn } from './tracked-repositories'

const ECOSYSTEMS: Record<string, string> = {
  ACTIONS: 'GitHub Actions',
  COMPOSER: 'Composer',
  ERLANG: 'Erlang',
  GO: 'Go',
  MAVEN: 'Maven',
  NPM: 'npm',
  NUGET: 'NuGet',
  PIP: 'pip',
  PUB: 'Pub',
  RUBYGEMS: 'RubyGems',
  RUST: 'Rust',
  SWIFT: 'Swift'
}

/** GitHub's ecosystem name as people write it; an unknown one as GitHub gives it. */
export const ecosystemLabel = (ecosystem: string): string => ECOSYSTEMS[ecosystem] ?? ecosystem

/** Critical and high show at once; moderate and low fold under the ones that do. */
export const pressing = (severity: DependabotSeverity): boolean =>
  severity === 'critical' || severity === 'high'

const rank = (severity: DependabotSeverity): number => DEPENDABOT_SEVERITIES.indexOf(severity)

/** An alert's snooze key: `owner/repo#number`, in lower case. */
const snoozeKey = (repository: string, alert: DependabotAlert): string =>
  `${repository.toLowerCase()}#${alert.number}`

/**
 * Whether a snooze keeps the alert out of sight at `now`: it hasn't ended, and the alert is the one
 * snoozed (same advisory) at no higher severity. Another alert number is never snoozed by it.
 */
function snoozed(
  alert: DependabotAlert,
  snooze: DependabotSnooze | undefined,
  now: number
): boolean {
  return (
    snooze !== undefined &&
    Date.parse(snooze.until) > now &&
    snooze.advisory === alert.advisory &&
    rank(alert.severity) >= rank(snooze.severity)
  )
}

/** The alerts of one dependency in one repository. */
export type PackageGroup = {
  /** Unique within the view: account, repository, ecosystem and package. */
  id: string
  ecosystem: string
  package: string
  /** The highest severity among its alerts shown. */
  severity: DependabotSeverity
  /** Shown alerts, most severe first. */
  alerts: DependabotAlert[]
  /** Its alerts snoozed now. */
  snoozed: DependabotAlert[]
}

export type RepositoryGroup = {
  /** `host/owner/repo`. */
  key: string
  account: GitHubAccount
  repository: string
  /** GitHub's id for the repository, as its alerts' read gave it. */
  id: string | null
  coverage: DependabotCoverage
  /** Open alerts GitHub counted, snoozed or not; null when it didn't say. */
  total: number | null
  /** Packages with an alert shown, most severe first. */
  packages: PackageGroup[]
  /** Packages whose every alert is snoozed. */
  snoozedPackages: PackageGroup[]
}

const groupOf = (
  id: string,
  alerts: DependabotAlert[],
  hidden: DependabotAlert[]
): PackageGroup | null => {
  const first = alerts[0] ?? hidden[0]
  if (first === undefined) return null
  // A package with alerts shown is as severe as those; one wholly snoozed, as its snoozed ones.
  const all = alerts.length > 0 ? alerts : hidden
  return {
    id,
    ecosystem: first.ecosystem,
    package: first.package,
    severity: all.reduce<DependabotSeverity>(
      (top, each) => (rank(each.severity) < rank(top) ? each.severity : top),
      'low'
    ),
    alerts,
    snoozed: hidden
  }
}

const bySeverity = (a: PackageGroup, b: PackageGroup): number =>
  rank(a.severity) - rank(b.severity) ||
  b.alerts.length - a.alerts.length ||
  a.package.localeCompare(b.package) ||
  a.ecosystem.localeCompare(b.ecosystem)

function matches(repository: string, alert: DependabotAlert, words: readonly string[]): boolean {
  const text =
    `${repository} ${repository.split('/')[1] ?? ''} ${ecosystemLabel(alert.ecosystem)} ${alert.package} ${alert.advisory} #${alert.number}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

/** Whether `host/owner/repo` is in the queue's scope. */
const inScope = (key: string, scope: QueueScope, workspaceRepositories: readonly string[]) =>
  scope.kind === 'all' ||
  inWorkspace(key, scope.kind === 'workspace' ? workspaceRepositories : [scope.repository])

/**
 * Every account's repositories in the scope, each with its alerts grouped by ecosystem and package,
 * snoozed ones apart. A search keeps only the packages it matches (by repository, ecosystem,
 * package, advisory id or `#number`) and the repositories that have one. Repositories with the
 * most severe packages come first.
 */
export function dependabotGroups(
  sources: readonly DependabotSource[],
  scope: QueueScope,
  query: string,
  workspaceRepositories: readonly string[],
  now: number
): RepositoryGroup[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const groups = sources.flatMap((source) =>
    source.repositories.flatMap((each): RepositoryGroup[] => {
      const key = `${source.account.host}/${each.repository}`
      if (!inScope(key, scope, workspaceRepositories)) return []
      const byPackage = new Map<string, { shown: DependabotAlert[]; hidden: DependabotAlert[] }>()
      for (const alert of each.alerts) {
        if (words.length > 0 && !matches(each.repository, alert, words)) continue
        const id = packageId(source.account, each.repository, alert)
        const entry = byPackage.get(id) ?? { shown: [], hidden: [] }
        if (snoozed(alert, source.snoozes[snoozeKey(each.repository, alert)], now))
          entry.hidden.push(alert)
        else entry.shown.push(alert)
        byPackage.set(id, entry)
      }
      const packages = [...byPackage].flatMap(([id, { shown, hidden }]) => {
        const group = groupOf(id, shown, hidden)
        return group === null ? [] : [group]
      })
      if (words.length > 0 && packages.length === 0) return []
      return [
        {
          key,
          account: source.account,
          repository: each.repository,
          id: each.id,
          coverage: each.coverage,
          total: each.total,
          packages: packages.filter((group) => group.alerts.length > 0).toSorted(bySeverity),
          snoozedPackages: packages
            .filter((group) => group.alerts.length === 0)
            .toSorted(bySeverity)
        }
      ]
    })
  )
  const top = (group: RepositoryGroup): number => {
    const first = group.packages[0]
    return first === undefined ? DEPENDABOT_SEVERITIES.length : rank(first.severity)
  }
  return groups.toSorted(
    (a, b) =>
      top(a) - top(b) ||
      b.packages.filter((each) => rank(each.severity) === top(b)).length -
        a.packages.filter((each) => rank(each.severity) === top(a)).length ||
      a.key.localeCompare(b.key)
  )
}

/** How many packages of each severity are shown, most severe first, only those with any. */
export function severityCounts(
  packages: readonly PackageGroup[]
): { severity: DependabotSeverity; count: number }[] {
  return DEPENDABOT_SEVERITIES.flatMap((severity) => {
    const count = packages.filter((each) => each.severity === severity).length
    return count === 0 ? [] : [{ severity, count }]
  })
}

/**
 * How many of the package's alerts shown list a first patched version, shown or not: never that
 * one fixes all.
 */
export const patchesListed = (group: PackageGroup): number =>
  group.alerts.filter((each) => each.firstPatched !== null || each.unshown.includes('firstPatched'))
    .length

/**
 * The alerts of a package that state one vulnerable range, and its patches. `range` is null when
 * the advisories don't state one, or (`rangeUnshown`) state it in a form not shown.
 */
export type PatchRange = {
  range: string | null
  rangeUnshown: boolean
  alerts: number
  /** Each distinct first patched version listed for the range, as the advisories give it. */
  patched: string[]
  /** How many of its alerts list a patched version in a form not shown. */
  patchUnshown: number
  /** How many of its alerts list no patched version. */
  unpatched: number
}

/**
 * The package's alerts shown, by the vulnerable range each advisory states, in the order shown:
 * what each range lists as patched, never one version as fixing them all or as installed. A range
 * or patch GitHub stated in a form not shown is counted as such, never as not stated or no patch.
 */
export function patchRanges(group: PackageGroup): PatchRange[] {
  const ranges = new Map<string, PatchRange>()
  for (const alert of group.alerts) {
    const rangeUnshown = alert.unshown.includes('vulnerableRange')
    // Ranges are never empty: these keys can't be one.
    const key = rangeUnshown ? '' : (alert.vulnerableRange ?? ' ')
    const entry = ranges.get(key) ?? {
      range: alert.vulnerableRange,
      rangeUnshown,
      alerts: 0,
      patched: [],
      patchUnshown: 0,
      unpatched: 0
    }
    entry.alerts++
    if (alert.firstPatched !== null) {
      if (!entry.patched.includes(alert.firstPatched)) entry.patched.push(alert.firstPatched)
    } else if (alert.unshown.includes('firstPatched')) entry.patchUnshown++
    else entry.unpatched++
    ranges.set(key, entry)
  }
  return [...ranges.values()]
}

/**
 * What the package's alerts shown say of a field, in words: the one value they state (noting when
 * some don't), `mixed` only for two or more distinct stated values, `none` when none states it.
 */
export function statedText<T>(
  group: PackageGroup,
  field: (alert: DependabotAlert) => T | null,
  word: (value: T) => string,
  mixed: string,
  none: string | null
): string | null {
  const all = group.alerts.map(field)
  const values = [...new Set(all.filter((each) => each !== null))]
  const [only] = values
  if (only === undefined) return none
  if (values.length > 1) return mixed
  return all.includes(null) ? `${word(only)} (not stated for all)` : word(only)
}

/**
 * What the package's alerts shown say of their manifest. Only manifests shown are told apart: one
 * GitHub stated in a form not shown is never taken for another, nor for one it left out.
 */
export function manifestText(group: PackageGroup): string | null {
  const shown = [...new Set(group.alerts.flatMap((each) => each.manifest ?? []))]
  const unshown = group.alerts.some((each) => each.unshown.includes('manifest'))
  const unstated = group.alerts.some(
    (each) => each.manifest === null && !each.unshown.includes('manifest')
  )
  if (shown.length > 1) return 'Several manifests'
  const [only = unshown ? 'Manifest not shown' : null] = shown
  if (only === null) return null
  const rest = [shown.length > 0 && unshown ? 'shown' : null, unstated ? 'stated' : null].filter(
    (each) => each !== null
  )
  return rest.length === 0 ? only : `${only} (not ${rest.join(' or ')} for all)`
}

/**
 * What Security's link under All counts of the packages in scope: each with an alert open on
 * GitHub once, snoozed or not; how many of them are wholly snoozed; and the most severe of the rest.
 * `top` is null when there is nothing but snoozed ones: nothing to act on now, nor all clear.
 */
export function openPackages(groups: readonly RepositoryGroup[]): {
  open: number
  snoozed: number
  top: DependabotSeverity | null
} {
  const actionable = groups.flatMap((each) => each.packages)
  const wholly = groups.reduce((sum, each) => sum + each.snoozedPackages.length, 0)
  const top = actionable.reduce<DependabotSeverity | null>(
    (most, each) => (most === null || rank(each.severity) < rank(most) ? each.severity : most),
    null
  )
  return { open: actionable.length + wholly, snoozed: wholly, top }
}

/**
 * Whether the repositories say, for certain, that nothing is open: every one read completely and
 * cleanly with GitHub counting no open alert. Snoozed, partial, failed or unread ones never do.
 */
export const confirmedZero = (groups: readonly RepositoryGroup[]): boolean =>
  groups.length > 0 && groups.every((each) => each.coverage === 'checked' && each.total === 0)

/** The order a summary names coverage in: what was read, then each reason it is incomplete. */
const COVERAGE_ORDER: readonly DependabotCoverage[] = [
  'checked',
  'partial',
  'not-enabled',
  'no-access',
  'unavailable',
  'skipped',
  'unread'
]

/**
 * How many repositories are in each coverage state, in {@link COVERAGE_ORDER}, only states with
 * any: alerts off, no access, a failed read and not read yet are never one count.
 */
export const coverageTally = (
  groups: readonly RepositoryGroup[]
): { coverage: DependabotCoverage; count: number }[] =>
  COVERAGE_ORDER.flatMap((coverage) => {
    const count = groups.filter((each) => each.coverage === coverage).length
    return count === 0 ? [] : [{ coverage, count }]
  })

/**
 * How far the queue listed the accounts' owned repositories, as far as the scope needs it:
 * - `done`: every account's owned repositories are listed, or the scope is one repository known;
 * - `running`: an account's were never listed and the queue is listing them now;
 * - `failed`: an account's were never listed and nothing is listing them;
 * - `capped`: only an account's most recently updated ones are listed.
 * Short of `done`, the scope may hold owned repositories none of whose alerts is tracked.
 */
export type OwnedListing = 'done' | 'running' | 'failed' | 'capped'

/**
 * What the scope's alerts can say now:
 * - `discovering`: none tracked in scope while the owned repositories are listed for the first time;
 * - `unlisted`: none tracked in scope, and the owned repositories were never listed: not known;
 * - `untracked`: no repository in scope is tracked (`archived` counts those left out);
 * - `reading`: one tracked in scope isn't read yet, or isn't in main's answer yet, and a read or
 *   refresh runs: an earlier read, of other repositories, isn't its answer;
 * - `read`: every one has an answer, or waits for Refresh.
 */
export type DependabotPhase = {
  phase: 'discovering' | 'unlisted' | 'untracked' | 'reading' | 'read'
  /** Tracked in scope, but not in main's answer yet: not read, never a zero. */
  unanswered: number
  listing: OwnedListing
  /** Archived repositories in scope, tracked: never read. */
  archived: number
}

/** The archived repositories the queue knows of the account, tracked; `owner/repo`, lower case. */
const archivedOf = (source: AttentionSource): Set<string> =>
  new Set([
    ...source.incoming.owned
      .filter((each) => each.archived && !stoppedIn(source.incoming, each.repository))
      .map((each) => each.repository.toLowerCase()),
    ...source.incoming.repositories
      .filter((each) => each.excluded === 'archived')
      .map((each) => each.repository.toLowerCase())
  ])

export function dependabotPhase(
  groups: readonly RepositoryGroup[],
  attention: readonly AttentionSource[],
  scope: QueueScope,
  workspaceRepositories: readonly string[],
  queueRefreshing: boolean,
  busy: boolean
): DependabotPhase {
  const scoped = (source: AttentionSource, repositories: Iterable<string>): string[] =>
    [...repositories]
      .filter((repository) =>
        inScope(`${source.account.host}/${repository}`, scope, workspaceRepositories)
      )
      .map((repository) => repositoryKey(source.account, repository))
  const targets = new Set(attention.flatMap((source) => scoped(source, alertTargets(source))))
  const archived = new Set(attention.flatMap((source) => scoped(source, archivedOf(source))))
  const answered = new Set(groups.map((each) => repositoryKey(each.account, each.repository)))
  const unanswered = [...targets].filter((key) => !answered.has(key)).length
  // One repository known to the queue needs no other listing; anything wider may hold unlisted ones.
  const known = scope.kind === 'repository' && targets.size + archived.size > 0
  const listing: OwnedListing = known
    ? 'done'
    : attention.some((source) => source.incoming.syncedAt === null)
      ? queueRefreshing
        ? 'running'
        : 'failed'
      : attention.some((source) => source.incoming.ownedTotal > source.incoming.owned.length)
        ? 'capped'
        : 'done'
  const phase =
    busy && (unanswered > 0 || groups.some((each) => each.coverage === 'unread'))
      ? 'reading'
      : groups.length > 0 || targets.size > 0
        ? 'read'
        : listing === 'running'
          ? 'discovering'
          : listing === 'failed'
            ? 'unlisted'
            : 'untracked'
  return { phase, unanswered, listing, archived: archived.size }
}

/**
 * The repositories alerts are read for, as main picks them from the queue's own read: those the
 * account tracks, owned or not, none stopped and archived ones left out; `owner/repo` in lower case.
 */
function alertTargets(source: AttentionSource): Set<string> {
  const { incoming } = source
  const archived = archivedOf(source)
  return new Set(
    trackedIn(incoming)
      .map((each) => each.repository.toLowerCase())
      .filter((each) => !archived.has(each))
  )
}

/**
 * The alerts read that the queue's view still covers: only of accounts it confirms, and only of
 * repositories they track now, snoozes included. A repository stopped, or no longer the
 * account's, goes at once, before main is asked again.
 */
export function visibleDependabot(
  sources: readonly DependabotSource[],
  attention: readonly AttentionSource[]
): DependabotSource[] {
  return sources.flatMap((source) => {
    const queue = attention.find(
      (each) =>
        each.account.host === source.account.host && each.account.login === source.account.login
    )
    if (queue === undefined) return []
    const targets = alertTargets(queue)
    return [
      {
        ...source,
        repositories: source.repositories.filter((each) =>
          targets.has(each.repository.toLowerCase())
        ),
        snoozes: Object.fromEntries(
          Object.entries(source.snoozes).filter(([key]) =>
            targets.has(key.slice(0, key.lastIndexOf('#')))
          )
        )
      }
    ]
  })
}

/** A package of an account's repository, as the screen keys it: focus, the one open. */
export const packageId = (
  account: GitHubAccount,
  repository: string,
  alert: Pick<DependabotAlert, 'ecosystem' | 'package'>
): string =>
  `${account.host} ${account.login} ${repository.toLowerCase()} ${alert.ecosystem} ${alert.package}`

/** A repository of an account, as reads are asked and tracked: `host login owner/repo`, lower case. */
export const repositoryKey = (account: GitHubAccount, repository: string): string =>
  `${account.host} ${account.login} ${repository}`.toLowerCase()

/** Every repository the queue's accounts track now, by {@link repositoryKey}. */
export const trackedKeys = (attention: readonly AttentionSource[]): Set<string> =>
  new Set(
    attention.flatMap((source) =>
      [...alertTargets(source)].map((repository) => repositoryKey(source.account, repository))
    )
  )

/**
 * The packages with an alert read now, snoozed or not, by {@link packageId}: anything kept on screen
 * for a package (the one open) is only for one of these. Pass what is visible.
 */
export const livePackages = (sources: readonly DependabotSource[]): Set<string> =>
  new Set(
    sources.flatMap((source) =>
      source.repositories.flatMap((each) =>
        each.alerts.map((alert) => packageId(source.account, each.repository, alert))
      )
    )
  )

/**
 * Whether Undo of a snooze still has something to undo that may be shown: every alert it names is
 * still read for that account and repository with the same advisory, and still snoozed, not ended.
 * Access lost, an alert gone, a snooze ended or restored: no.
 */
export function liveUndo(
  undo: {
    account: GitHubAccount
    repository: string
    alerts: readonly Pick<DependabotAlert, 'number' | 'advisory'>[]
  },
  sources: readonly DependabotSource[],
  now: number
): boolean {
  const source = sources.find(
    (each) => each.account.host === undo.account.host && each.account.login === undo.account.login
  )
  const read = source?.repositories.find(
    (each) => each.repository.toLowerCase() === undo.repository.toLowerCase()
  )
  if (source === undefined || read === undefined || undo.alerts.length === 0) return false
  return undo.alerts.every((alert) => {
    const kept = source.snoozes[`${undo.repository.toLowerCase()}#${alert.number}`]
    return (
      kept !== undefined &&
      kept.advisory === alert.advisory &&
      Date.parse(kept.until) > now &&
      read.alerts.some((each) => each.number === alert.number && each.advisory === alert.advisory)
    )
  })
}

/** What this opening asked for that is still tracked: one stopped, or of an account gone, is forgotten. */
export function stillAsked(
  asked: ReadonlySet<string>,
  attention: readonly AttentionSource[]
): Set<string> {
  const tracked = trackedKeys(attention)
  return new Set([...asked].filter((key) => tracked.has(key)))
}

/**
 * The repositories a catch-up reads: tracked, not read yet, and not asked for this opening. Asked
 * keys of repositories no longer tracked are to be forgotten first, so one tracked again is read.
 */
export const catchUpDue = (
  sources: readonly DependabotSource[],
  asked: ReadonlySet<string>
): string[] =>
  sources.flatMap((source) =>
    source.repositories
      .filter((each) => each.coverage === 'unread')
      .map((each) => repositoryKey(source.account, each.repository))
      .filter((key) => !asked.has(key))
  )
