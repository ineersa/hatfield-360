import type { AttentionProblem, GitHubAccount } from '../../shared/github-attention-api'
import { HEALTH_READ_LIMIT } from '../../shared/repository-health-api'
import {
  DEPENDABOT_ALERTS_READ,
  DEPENDABOT_SEVERITIES,
  type DependabotAlert,
  type DependabotRepository,
  type DependabotSeverity,
  type DependabotSnooze,
  type DependabotSource
} from '../../shared/dependabot-api'
import { isPlainObject } from '../../shared/plain-object'
import { githubText, safeRepository } from './github-text'
import { redactedText } from './pull-request-attention'

/** Repositories per request. */
export const DEPENDABOT_BATCH = 10

const ALERT_FIELDS = `number createdAt dependencyScope dependencyRelationship vulnerableManifestPath securityVulnerability{package{ecosystem name} severity vulnerableVersionRange firstPatchedVersion{identifier} advisory{ghsaId summary}}`

/**
 * One request for `count` repositories, `o{i}`/`n{i}` their owner and name. Each is asked twice
 * under its own alias: whether alerts are on (`m{i}`), and its open alerts (`a{i}`), so a flag the
 * account may not read can't take the alerts down with it.
 */
export const dependabotQuery = (count: number): string => {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((index) => `$o${index}:String!,$n${index}:String!`).join(',')
  const aliases = indexes
    .map(
      (index) =>
        `m${index}:repository(owner:$o${index},name:$n${index}){nameWithOwner hasVulnerabilityAlertsEnabled} a${index}:repository(owner:$o${index},name:$n${index}){nameWithOwner vulnerabilityAlerts(states:[OPEN],first:${DEPENDABOT_ALERTS_READ}){totalCount nodes{${ALERT_FIELDS}}}}`
    )
    .join(' ')
  return `query(${variables}){viewer{login} ${aliases}}`
}

const SEVERITY: Record<string, DependabotSeverity> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MODERATE: 'moderate',
  LOW: 'low'
}
const SCOPE: Record<string, DependabotAlert['scope']> = {
  RUNTIME: 'runtime',
  DEVELOPMENT: 'development'
}
const RELATIONSHIP: Record<string, DependabotAlert['relationship']> = {
  DIRECT: 'direct',
  TRANSITIVE: 'transitive'
}

/** `GHSA-xxxx-xxxx-xxxx`, GitHub's advisory ids. */
export const ADVISORY_ID = /^GHSA(-[a-z0-9]{4}){3}$/i

/** Control, zero-width and direction-changing characters, which a name shown as text never needs. */
function hidden(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
      return true
  }
  return false
}

/** A short name or version as GitHub gives it, kept only when nothing in it needs hiding. */
function plain(value: unknown, limit: number): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    !hidden(value) &&
    githubText(value) === value
    ? value
    : null
}

/** A date as GitHub gives it, in one form; null when it isn't one. */
function dateOf(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(value))
    return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

const SUMMARY_LIMIT = 300

/**
 * One alert of `repository` on `host`, or null when it isn't one in a form this app shows: without
 * a vulnerability, an advisory id, a known severity or a package name it can show safely. Optional
 * fields GitHub left out, or that aren't safe to show, are null: never guessed.
 */
function alertOf(node: unknown, repository: string, host: string): DependabotAlert | null {
  if (!isPlainObject(node)) return null
  const { number } = node
  const vulnerability = node['securityVulnerability']
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) return null
  if (!isPlainObject(vulnerability)) return null
  const pkg = vulnerability['package']
  const advisory = vulnerability['advisory']
  if (!isPlainObject(pkg) || !isPlainObject(advisory)) return null
  const severity = SEVERITY[String(vulnerability['severity'])]
  const ecosystem = pkg['ecosystem']
  const name = plain(pkg['name'], 214)
  const id = advisory['ghsaId']
  const createdAt = dateOf(node['createdAt'])
  if (
    severity === undefined ||
    typeof ecosystem !== 'string' ||
    !/^[A-Z_]{1,30}$/.test(ecosystem) ||
    name === null ||
    typeof id !== 'string' ||
    !ADVISORY_ID.test(id) ||
    createdAt === null
  )
    return null
  const patched = vulnerability['firstPatchedVersion']
  const summary = advisory['summary']
  return {
    number,
    advisory: id,
    summary:
      typeof summary === 'string'
        ? redactedText(summary.replace(/\s+/g, ' ').trim(), SUMMARY_LIMIT)
        : '',
    severity,
    ecosystem,
    package: name,
    manifest: plain(node['vulnerableManifestPath'], 300),
    scope: SCOPE[String(node['dependencyScope'])] ?? null,
    relationship: RELATIONSHIP[String(node['dependencyRelationship'])] ?? null,
    vulnerableRange: plain(vulnerability['vulnerableVersionRange'], 100),
    firstPatched: isPlainObject(patched) ? plain(patched['identifier'], 100) : null,
    createdAt,
    url: `https://${host}/${repository}/security/dependabot/${number}`
  }
}

/** An error GitHub reported with a query's answer: only its kind and where, never its words. */
type AnswerError = { type: string | null; path: string[] }

function errorsOf(value: unknown): AnswerError[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((each: unknown) => {
    if (!isPlainObject(each)) return [{ type: null, path: [] }]
    const { type, path } = each
    return [
      {
        type: typeof type === 'string' ? type : null,
        path: Array.isArray(path) ? path.map((part: unknown) => String(part)) : []
      }
    ]
  })
}

/** The alias's repository, when it is the one asked for; null otherwise. */
function aliased(data: Record<string, unknown>, alias: string, repository: string) {
  const value = data[alias]
  return isPlainObject(value) &&
    typeof value['nameWithOwner'] === 'string' &&
    value['nameWithOwner'].toLowerCase() === repository.toLowerCase()
    ? value
    : null
}

/**
 * What one repository's part of an answer confirms. Zero needs alerts on and a complete, clean
 * read; off needs GitHub's own flag saying so; no access needs GitHub refusing the alerts
 * themselves. Anything else that didn't read every alert is partial or unavailable.
 */
function repositoryAlerts(
  data: Record<string, unknown>,
  errors: readonly AnswerError[],
  index: number,
  repository: string,
  host: string
): DependabotRepository {
  const meta = aliased(data, `m${index}`, repository)
  const answered = aliased(data, `a${index}`, repository)
  const enabled =
    typeof meta?.['hasVulnerabilityAlertsEnabled'] === 'boolean'
      ? meta['hasVulnerabilityAlertsEnabled']
      : null
  const own = errors.filter((error) => error.path[0] === `a${index}`)
  const forbidden = own.some(
    (error) => error.type === 'FORBIDDEN' && error.path[1] === 'vulnerabilityAlerts'
  )
  const alerts = answered?.['vulnerabilityAlerts']
  const total = isPlainObject(alerts) ? alerts['totalCount'] : null
  const nodes = isPlainObject(alerts) ? alerts['nodes'] : null
  const name = typeof answered?.['nameWithOwner'] === 'string' ? answered['nameWithOwner'] : null
  const shown = name !== null && safeRepository(name) ? name : repository
  if (
    !Array.isArray(nodes) ||
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < 0
  )
    return {
      repository: shown,
      coverage: enabled === false ? 'not-enabled' : forbidden ? 'no-access' : 'unavailable',
      total: null,
      alerts: []
    }
  const read = nodes.map((node: unknown) => alertOf(node, shown, host))
  const valid = read.filter((each) => each !== null)
  const numbers = new Set(valid.map((each) => each.number))
  const clean = own.length === 0 && valid.length === nodes.length && numbers.size === valid.length
  // A duplicate number makes the read unclean; only the first of each is shown.
  const unique = valid.filter(
    (each, at) => valid.findIndex((other) => other.number === each.number) === at
  )
  if (unique.length === 0 && total === 0 && nodes.length === 0)
    return {
      repository: shown,
      coverage:
        enabled === true && clean ? 'checked' : enabled === false ? 'not-enabled' : 'unavailable',
      total: enabled === true && clean ? 0 : null,
      alerts: []
    }
  return {
    repository: shown,
    coverage: clean && enabled !== false && unique.length === total ? 'checked' : 'partial',
    total,
    alerts: unique.toSorted(
      (a, b) =>
        DEPENDABOT_SEVERITIES.indexOf(a.severity) - DEPENDABOT_SEVERITIES.indexOf(b.severity) ||
        a.number - b.number
    )
  }
}

/**
 * The repositories of an answer to {@link dependabotQuery}, in the order asked, and who GitHub
 * answered for; null when it isn't an answer. gh's output is only read here, never kept.
 */
export function dependabotAnswer(
  json: string,
  repositories: readonly string[],
  host: string
): { viewer: string; repositories: DependabotRepository[] } | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(data) || !isPlainObject(viewer) || typeof viewer['login'] !== 'string')
    return null
  const errors = errorsOf(isPlainObject(value) ? value['errors'] : null)
  return {
    viewer: viewer['login'],
    repositories: repositories.map((repository, index) =>
      repositoryAlerts(data, errors, index, repository, host)
    )
  }
}

/** One account's latest refresh: when it ended, why it stopped, and each repository it read. */
export type AccountAlerts = {
  syncedAt: string
  problem: AttentionProblem | null
  /** By `owner/repo` in lower case. */
  repositories: Map<string, DependabotRepository>
}

/** Snoozes that haven't ended at `now`. */
export const runningSnoozes = (
  snoozes: Record<string, DependabotSnooze>,
  now: number
): Record<string, DependabotSnooze> =>
  Object.fromEntries(Object.entries(snoozes).filter(([, each]) => Date.parse(each.until) > now))

/**
 * The account's alerts for the repositories it owns or pins now (`targets`, in the order read): one
 * no longer a target isn't shown, one past the most a refresh reads is skipped whatever was read of
 * it before, and one the latest refresh didn't reach is unavailable after a failure, else unread.
 */
export function dependabotSource(
  account: GitHubAccount,
  state: AccountAlerts | undefined,
  targets: readonly string[],
  snoozes: Record<string, DependabotSnooze>
): DependabotSource {
  return {
    account,
    syncedAt: state?.syncedAt ?? null,
    problem: state?.problem ?? null,
    repositories: targets.map((repository, index): DependabotRepository => {
      const read = state?.repositories.get(repository.toLowerCase())
      if (index < HEALTH_READ_LIMIT && read !== undefined) return read
      return {
        repository,
        coverage:
          index >= HEALTH_READ_LIMIT
            ? 'skipped'
            : state?.problem === null || state === undefined
              ? 'unread'
              : 'unavailable',
        total: null,
        alerts: []
      }
    }),
    snoozes
  }
}
