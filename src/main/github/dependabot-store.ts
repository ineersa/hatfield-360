import { homedir } from 'node:os'
import { snoozeUntil } from '../../shared/github-attention'
import type { AttentionProblem, GitHubAccount } from '../../shared/github-attention-api'
import {
  DEPENDABOT_SEVERITIES,
  DEPENDABOT_ALERTS_READ,
  type DependabotRepository,
  type DependabotSnooze,
  type DependabotSnoozeResult,
  type DependabotView
} from '../../shared/dependabot-api'
import { isPlainObject } from '../../shared/plain-object'
import { HEALTH_READ_LIMIT } from '../../shared/repository-health-api'
import { runGh } from '../git/review'
import { featureBoundary, featureRun, ofThisRun } from '../settings/feature-context'
import { healthTargets, healthTargetsNow } from './attention-store'
import {
  ADVISORY_ID,
  type AccountAlerts,
  DEPENDABOT_BATCH,
  dependabotAnswer,
  dependabotQuery,
  dependabotSource,
  keptSnoozes,
  prunedAlerts
} from './dependabot-alerts'
import { safeRepository } from './github-text'
import { problemOf } from './incoming-sources'
import { knownHost, knownLogin } from './pull-request-attention'
import { changedSince, onTrackingChanged, trackingTicket } from './repository-tracking'

/**
 * Open Dependabot alerts per account (host and login), in memory only: nothing of them is written
 * to disk, and an account gh no longer confirms is forgotten, with its snoozes.
 */
const states = new Map<string, AccountAlerts>()
/** Local snoozes by account, then by `owner/repo#number` in lower case. */
const snoozes = new Map<string, Record<string, DependabotSnooze>>()
/** The refresh running for each account, which another one joins instead of reading again. */
const refreshing = new Map<string, Promise<void>>()

const accountKey = (account: GitHubAccount): string => `${account.host} ${account.login}`

const UNKNOWN_ANSWER = 'GitHub answered for another account, or in a form this app does not know.'

/** Forgets every account but those gh confirms now, with everything read or snoozed for it. */
function keepOnly(accounts: readonly GitHubAccount[]): void {
  const kept = new Set(accounts.map(accountKey))
  for (const key of states.keys()) if (!kept.has(key)) states.delete(key)
  for (const key of snoozes.keys()) if (!kept.has(key)) snoozes.delete(key)
}

/**
 * Prunes what is kept of the account to the repositories it tracks now and the alerts last read
 * for them, and returns its snoozes left: nothing of a repository unpinned, no longer the
 * account's, or of an alert gone is kept or sent.
 */
function pruneAccount(
  account: GitHubAccount,
  targets: readonly string[],
  now: number
): Record<string, DependabotSnooze> {
  const key = accountKey(account)
  const state = prunedAlerts(states.get(key), targets)
  if (state === undefined) states.delete(key)
  else states.set(key, state)
  const kept = keptSnoozes(snoozes.get(key) ?? {}, state, now)
  snoozes.set(key, kept)
  return kept
}

// A repository stopped is forgotten, with its snoozes, before it can be tracked again.
onTrackingChanged(async (account, repository) => {
  const key = accountKey(account)
  const name = repository.toLowerCase()
  const state = states.get(key)
  if (state !== undefined)
    states.set(key, {
      ...state,
      repositories: new Map([...state.repositories].filter(([each]) => each !== name))
    })
  const held = snoozes.get(key)
  if (held !== undefined)
    snoozes.set(
      key,
      Object.fromEntries(
        Object.entries(held).filter(([each]) => each.slice(0, each.lastIndexOf('#')) !== name)
      )
    )
})

/**
 * The alerts read since the app started, for the accounts gh confirms now and the repositories
 * each owns or pins now. Asks GitHub only who is signed in.
 */
export async function readDependabot(): Promise<DependabotView> {
  // Only this run's refreshes: one begun before GitHub was turned off is never waited on.
  await Promise.allSettled(ofThisRun(refreshing))
  const targets = await healthTargets()
  featureBoundary()
  if (targets.status !== 'ready') {
    keepOnly([])
    return targets
  }
  keepOnly(targets.accounts.map(({ account }) => account))
  const now = Date.now()
  return {
    status: 'ready',
    sources: targets.accounts.map(({ account, repositories }) => {
      const kept = pruneAccount(account, repositories, now)
      return dependabotSource(account, states.get(accountKey(account)), repositories, kept)
    })
  }
}

/**
 * Reads the account's open alerts, {@link DEPENDABOT_BATCH} repositories a request, one request
 * after another, at most {@link HEALTH_READ_LIMIT}. Every answer must be the account's: one for
 * another login drops everything read for it. A failure stops the refresh; what it didn't reach is
 * unavailable. gh is asked again who is signed in before anything is kept.
 */
async function refreshAccount(
  gh: string,
  account: GitHubAccount,
  repositories: readonly string[]
): Promise<void> {
  const ticket = trackingTicket(account)
  // Only those still read once the ticket is taken: one stopped since the targets were found isn't asked about.
  const targets = new Set((await healthTargetsNow(account))?.map((each) => each.toLowerCase()))
  const read = new Map<string, DependabotRepository>()
  let problem: AttentionProblem | null = null
  const toRead = repositories.slice(0, HEALTH_READ_LIMIT)
  for (let start = 0; start < toRead.length && problem === null; start += DEPENDABOT_BATCH) {
    // GitHub isn't asked about a repository whose tracking changed since the read began.
    const batch = toRead
      .slice(start, start + DEPENDABOT_BATCH)
      .filter(
        (repository) =>
          targets.has(repository.toLowerCase()) && !changedSince(account, repository, ticket)
      )
    if (batch.length === 0) continue
    const run = await runGh(gh, homedir(), [
      'api',
      'graphql',
      '--hostname',
      account.host,
      '-f',
      `query=${dependabotQuery(batch.length)}`,
      // -f passes text as is; -F would read a value starting with @ as a file.
      ...batch.flatMap((repository, index) => {
        const [owner = '', name = ''] = repository.split('/')
        return ['-f', `o${index}=${owner}`, '-f', `n${index}=${name}`]
      })
    ])
    const answer = run.timedOut ? null : dependabotAnswer(run.stdout, batch, account.host)
    if (answer === null) {
      problem =
        run.exitCode !== 0 || run.timedOut
          ? problemOf(run)
          : { kind: 'failed', message: UNKNOWN_ANSWER }
      break
    }
    if (answer.viewer !== account.login) {
      // Another login's answer: nothing read in this refresh is the account's for sure.
      read.clear()
      problem = { kind: 'failed', message: UNKNOWN_ANSWER }
      break
    }
    answer.repositories.forEach((each, index) => {
      const asked = batch[index]
      if (asked !== undefined) read.set(asked.toLowerCase(), each)
    })
  }
  const after = await healthTargets()
  // Turned off meanwhile, GitHub keeps what it had.
  featureBoundary()
  const still =
    after.status === 'ready'
      ? after.accounts.find(
          (each) => each.account.host === account.host && each.account.login === account.login
        )
      : undefined
  if (still === undefined) {
    // Signed out, or another account, while it read: nothing of it is kept.
    states.delete(accountKey(account))
    snoozes.delete(accountKey(account))
    return
  }
  // A repository whose tracking changed meanwhile keeps what is kept of it now: nothing, once stopped.
  const held = states.get(accountKey(account))?.repositories
  for (const key of read.keys())
    if (changedSince(account, key, ticket)) {
      const now = held?.get(key)
      if (now === undefined) read.delete(key)
      else read.set(key, now)
    }
  states.set(accountKey(account), {
    syncedAt: new Date().toISOString(),
    problem,
    repositories: read
  })
  // Only what is tracked now, and snoozes only of alerts this read still shows.
  pruneAccount(account, still.repositories, Date.now())
}

/** Reads every confirmed account's open alerts from GitHub; a refresh already running is joined. */
export async function refreshDependabot(): Promise<DependabotView> {
  const targets = await healthTargets()
  if (targets.status === 'ready')
    await Promise.all(
      targets.accounts.map(({ account, repositories }) => {
        // Only a refresh of this same GitHub run is joined: not one begun before GitHub was turned off.
        const key = `${featureRun()} ${accountKey(account)}`
        const running =
          refreshing.get(key) ??
          refreshAccount(targets.gh, account, repositories).finally(() => refreshing.delete(key))
        refreshing.set(key, running)
        return running
      })
    )
  return readDependabot()
}

/**
 * The repository's name as GitHub gave it, when the account gh confirms now tracks it and its
 * latest read found open alerts; null otherwise.
 */
export async function repositoryWithAlerts(
  account: GitHubAccount,
  repository: string
): Promise<string | null> {
  const targets = await healthTargets()
  if (targets.status !== 'ready') return null
  const name = repository.toLowerCase()
  const tracked = targets.accounts
    .find((each) => accountKey(each.account) === accountKey(account))
    ?.repositories.find((each) => each.toLowerCase() === name)
  const read =
    tracked === undefined ? undefined : states.get(accountKey(account))?.repositories.get(name)
  return read !== undefined && read.total !== null && read.total > 0 ? read.repository : null
}

type Snoozed = { number: number; advisory: string; severity: string }

function snoozedOf(value: unknown): Snoozed[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > DEPENDABOT_ALERTS_READ)
    return null
  const alerts = value.map((each: unknown) => {
    if (!isPlainObject(each)) return null
    const { number, advisory, severity } = each
    return typeof number === 'number' &&
      Number.isSafeInteger(number) &&
      number > 0 &&
      typeof advisory === 'string' &&
      ADVISORY_ID.test(advisory) &&
      typeof severity === 'string'
      ? { number, advisory, severity }
      : null
  })
  return alerts.every((each) => each !== null) ? alerts.filter((each) => each !== null) : null
}

/**
 * Snoozes alerts until tomorrow morning, or brings them back, for the account gh confirms now:
 * only alerts read for it, as they were shown (same advisory and severity). In memory only.
 */
export async function snoozeDependabot(request: unknown): Promise<DependabotSnoozeResult> {
  if (!isPlainObject(request) || !isPlainObject(request['account']))
    throw new Error('Invalid snooze request.')
  const { host, login } = request['account']
  const { repository, action } = request
  const alerts = snoozedOf(request['alerts'])
  if (
    typeof host !== 'string' ||
    !knownHost(host) ||
    typeof login !== 'string' ||
    !knownLogin(login) ||
    !safeRepository(repository) ||
    (action !== 'snooze' && action !== 'restore') ||
    alerts === null
  )
    throw new Error('Invalid snooze request.')
  const account = { host, login }
  const targets = await healthTargets()
  featureBoundary()
  const target =
    targets.status === 'ready'
      ? targets.accounts.find((each) => each.account.host === host && each.account.login === login)
      : undefined
  if (targets.status === 'ready') keepOnly(targets.accounts.map((each) => each.account))
  else keepOnly([])
  if (!target?.repositories.some((each) => each.toLowerCase() === repository.toLowerCase()))
    return { status: 'unavailable' }
  const now = Date.now()
  const next = { ...pruneAccount(account, target.repositories, now) }
  const read = states.get(accountKey(account))?.repositories.get(repository.toLowerCase())
  const listed = alerts.every((alert) =>
    read?.alerts.some(
      (each) =>
        each.number === alert.number &&
        each.advisory === alert.advisory &&
        each.severity === alert.severity
    )
  )
  if (read === undefined || !listed) return { status: 'unavailable' }
  for (const alert of alerts) {
    const key = `${repository.toLowerCase()}#${alert.number}`
    const severity = DEPENDABOT_SEVERITIES.find((each) => each === alert.severity)
    if (action === 'restore' || severity === undefined) delete next[key]
    else
      next[key] = {
        until: snoozeUntil('tomorrow', new Date(now)),
        advisory: alert.advisory,
        severity
      }
  }
  snoozes.set(accountKey(account), next)
  return { status: 'done', snoozes: next }
}
