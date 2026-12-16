import { app } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { HEALTH_READ_LIMIT, type RepositoryHealthView } from '../../shared/repository-health-api'
import { writeFileAtomic } from '../files/atomic-write'
import { type GhRun, runGh } from '../git/review'
import { featureBoundary, featureRun, ofThisRun } from '../settings/feature-context'
import { healthTargets } from './attention-store'
import { HEALTH_BATCH, healthAnswer, healthQuery } from './default-branch-health'
import { problemOf, problemText } from './incoming-sources'
import {
  accountKey,
  entryRead,
  type HealthState,
  healthPruned,
  healthSource,
  healthFile,
  healthStatesOf,
  NO_HEALTH,
  UNKNOWN_ANSWER
} from './repository-health-sources'

/**
 * `userData/github-repositories.json`: per account (host and login), the default branches last
 * read. Private to the user; nothing in it goes back to GitHub.
 */
const FILE_NAME = 'github-repositories.json'

let states: Map<string, HealthState> | null = null
let loading: Promise<Map<string, HealthState>> | null = null
let writing: Promise<void> = Promise.resolve()
/** The refresh running for each account, which another one joins instead of reading again. */
const refreshing = new Map<string, Promise<void>>()

const file = (): string => join(app.getPath('userData'), FILE_NAME)

/**
 * The file read back: each account checked again ({@link healthStateOf}), and the file written
 * again when that left anything out, so nothing unchecked stays on disk.
 */
function load(): Promise<Map<string, HealthState>> {
  if (states) return Promise.resolve(states)
  loading ??= readFile(file(), 'utf8')
    .then((contents) => {
      const loaded = healthStatesOf(contents)
      if (healthFile(loaded) !== contents) void save(loaded).catch(() => undefined)
      return loaded
    })
    .catch(() => new Map<string, HealthState>())
    .then((loaded) => (states = loaded))
  return loading
}

function save(saved: Map<string, HealthState>): Promise<void> {
  const contents = healthFile(saved)
  writing = writing
    .catch(() => undefined)
    .then(async () => {
      // Names and releases of private repositories: readable by the user only, from the first write.
      await mkdir(app.getPath('userData'), { recursive: true })
      await writeFile(file(), '', { flag: 'wx', mode: 0o600 }).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      })
      await writeFileAtomic(file(), contents)
    })
  return writing
}

/**
 * The default branches as last read, for the accounts gh confirms now and the repositories each
 * owns or pins now: another login's are never shown. Asks GitHub only who is signed in.
 */
export async function readRepositoryHealth(): Promise<RepositoryHealthView> {
  // Only this run's refreshes: one begun before GitHub was turned off is never waited on.
  await Promise.allSettled(ofThisRun(refreshing))
  const targets = await healthTargets()
  if (targets.status !== 'ready') return targets
  const saved = await load()
  return {
    status: 'ready',
    sources: targets.accounts.map(({ account, repositories }) =>
      healthSource(account, saved.get(accountKey(account)) ?? NO_HEALTH, repositories)
    )
  }
}

/**
 * Reads the account's default branches, {@link HEALTH_BATCH} repositories a request, one request
 * after another, at most {@link HEALTH_READ_LIMIT}. A request that fails stops the refresh: what
 * it didn't read keeps the earlier read, unconfirmed.
 */
async function refreshAccount(
  gh: string,
  account: GitHubAccount,
  repositories: readonly string[]
): Promise<void> {
  const saved = await load()
  const before = healthPruned(saved.get(accountKey(account)) ?? NO_HEALTH, repositories)
  const entries = { ...before.entries }
  const now = new Date().toISOString()
  const toRead = repositories.slice(0, HEALTH_READ_LIMIT)
  let problem: HealthState['problem'] = null
  for (let start = 0; start < toRead.length; start += HEALTH_BATCH) {
    const batch = toRead.slice(start, start + HEALTH_BATCH)
    const run: GhRun | null =
      problem === null
        ? await runGh(gh, homedir(), [
            'api',
            'graphql',
            '--hostname',
            account.host,
            '-f',
            `query=${healthQuery(batch.length)}`,
            // -f passes text as is; -F would read a value starting with @ as a file.
            ...batch.flatMap((repository, index) => {
              const [owner = '', name = ''] = repository.split('/')
              return ['-f', `o${index}=${owner}`, '-f', `n${index}=${name}`]
            })
          ])
        : null
    // A repository GitHub can't find fails the request but leaves the others' answers.
    const answer: ReturnType<typeof healthAnswer> =
      run === null || run.timedOut ? null : healthAnswer(run.stdout, batch.length)
    if (problem === null && run !== null && (answer === null || answer.viewer !== account.login))
      problem =
        answer === null && run.exitCode !== 0
          ? problemOf(run)
          : { kind: 'failed', message: UNKNOWN_ANSWER }
    const failed = problem === null ? null : problemText(problem)
    batch.forEach((repository, index) => {
      const key = repository.toLowerCase()
      entries[key] = entryRead({
        repository,
        before: before.entries[key],
        answer: failed === null ? (answer?.repositories[index] ?? null) : null,
        failed,
        host: account.host,
        now
      })
    })
  }
  const latest = await load()
  // Turned off meanwhile, GitHub keeps what it had.
  featureBoundary()
  latest.set(accountKey(account), {
    syncedAt: problem === null ? now : before.syncedAt,
    problem,
    entries
  })
  await save(latest)
}

/** Reads every confirmed account's default branches from GitHub; a refresh already running is joined. */
export async function refreshRepositoryHealth(): Promise<RepositoryHealthView> {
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
  return readRepositoryHealth()
}
