import { isPlainObject } from '../../shared/plain-object'
import type {
  HeadCheck,
  HeadChecks,
  HeadCheckState,
  LatestRelease,
  RepositoryHealth
} from '../../shared/repository-health-api'
import { githubText } from './github-text'
import { safeRepository } from './incoming-issues'
import { connection, kept, type Shape } from './pull-request-attention'

/** Repositories per request, and checks read on each HEAD: past these, the rollup still counts them. */
export const HEALTH_BATCH = 10
const CONTEXTS_READ = 50

const REPOSITORY_FIELDS = `nameWithOwner isArchived hasIssuesEnabled pullRequests(states:OPEN){totalCount} issues(states:OPEN){totalCount} defaultBranchRef{name target{__typename ...on Commit{oid committedDate statusCheckRollup{state contexts(first:${CONTEXTS_READ}){totalCount nodes{__typename ...on CheckRun{databaseId name status conclusion checkSuite{workflowRun{databaseId}}} ...on StatusContext{context state}}}}}}} latestRelease{tagName name url publishedAt isDraft isPrerelease}`

/** One request for `count` repositories, `o{i}`/`n{i}` their owner and name. */
export const healthQuery = (count: number): string => {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((index) => `$o${index}:String!,$n${index}:String!`).join(',')
  const aliases = indexes
    .map((index) => `r${index}:repository(owner:$o${index},name:$n${index}){${REPOSITORY_FIELDS}}`)
    .join(' ')
  return `query(${variables}){viewer{login} ${aliases}}`
}

/** What is kept of a repository's answer: the fields asked for, texts made safe. */
const ANSWERED: Shape = {
  nameWithOwner: 'value',
  isArchived: 'value',
  hasIssuesEnabled: 'value',
  pullRequests: { totalCount: 'value' },
  issues: { totalCount: 'value' },
  defaultBranchRef: {
    name: 'text',
    target: {
      __typename: 'value',
      oid: 'value',
      committedDate: 'value',
      statusCheckRollup: {
        state: 'value',
        contexts: {
          totalCount: 'value',
          nodes: {
            __typename: 'value',
            databaseId: 'value',
            name: 'text',
            status: 'value',
            conclusion: 'value',
            checkSuite: { workflowRun: { databaseId: 'value' } },
            context: 'text',
            state: 'value'
          }
        }
      }
    }
  },
  latestRelease: {
    tagName: 'value',
    name: 'text',
    url: 'value',
    publishedAt: 'value',
    isDraft: 'value',
    isPrerelease: 'value'
  }
}

/** A repository's answer as kept, fresh or read back from the cache; null when there is none. */
export const keptRepository = (value: unknown): Record<string, unknown> | null => {
  const repository = kept(value, ANSWERED)
  return isPlainObject(repository) ? repository : null
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/**
 * The repositories of an answer to {@link healthQuery}, kept, in the order asked; null for one
 * GitHub didn't answer (renamed, deleted, no access). Null when it isn't an answer.
 */
export function healthAnswer(
  json: string,
  repositories: number
): { viewer: string; repositories: (Record<string, unknown> | null)[] } | null {
  const value = parse(json)
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(data) || !isPlainObject(viewer) || typeof viewer['login'] !== 'string')
    return null
  return {
    viewer: viewer['login'],
    repositories: Array.from({ length: repositories }, (_, index) =>
      keptRepository(data[`r${index}`])
    )
  }
}

const text = (value: unknown): value is string => typeof value === 'string'
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const date = (value: unknown): value is string => text(value) && !Number.isNaN(Date.parse(value))

const RUN_STATES: Record<string, HeadCheckState> = {
  SUCCESS: 'passed',
  FAILURE: 'failed',
  TIMED_OUT: 'failed',
  STARTUP_FAILURE: 'failed',
  ACTION_REQUIRED: 'failed',
  CANCELLED: 'cancelled',
  NEUTRAL: 'skipped',
  SKIPPED: 'skipped',
  STALE: 'skipped'
}

const STATUS_STATES: Record<string, HeadCheckState> = {
  SUCCESS: 'passed',
  FAILURE: 'failed',
  ERROR: 'failed',
  PENDING: 'running',
  EXPECTED: 'running'
}

const ROLLUP_STATES = new Set(['SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED'])

/** Most pressing first: the order the checks that didn't pass are listed in. */
const PROBLEM_ORDER: readonly HeadCheck['state'][] = ['failed', 'cancelled', 'unknown', 'running']

type Read = { kind: HeadCheck['kind']; name: string; state: HeadCheckState; run: number | null }

/** One check of the rollup, or null when it isn't one this app knows. */
function checkOf(node: unknown): Read | null {
  if (!isPlainObject(node)) return null
  if (node['__typename'] === 'CheckRun') {
    const { name, status, conclusion } = node
    const suite = isPlainObject(node['checkSuite']) ? node['checkSuite'] : null
    const workflowRun =
      suite !== null && isPlainObject(suite['workflowRun']) ? suite['workflowRun'] : null
    const run = workflowRun === null ? null : workflowRun['databaseId']
    if (!text(name) || !text(status) || (conclusion !== null && !text(conclusion))) return null
    if (run !== null && !(count(run) && run > 0)) return null
    const state =
      status !== 'COMPLETED'
        ? 'running'
        : text(conclusion)
          ? (RUN_STATES[conclusion] ?? 'unknown')
          : 'unknown'
    return { kind: run === null ? 'check' : 'actions', name, state, run }
  }
  if (node['__typename'] === 'StatusContext') {
    const { context, state } = node
    if (!text(context) || !text(state)) return null
    return { kind: 'status', name: context, state: STATUS_STATES[state] ?? 'unknown', run: null }
  }
  return null
}

/**
 * HEAD's checks, judged on the rollup GitHub keeps for the commit now (never on earlier runs): a
 * failure is named only when a check read failed, a cancellation only when every check that
 * didn't pass was read and cancelled, and success only with a passing check among those read.
 */
function headChecksOf(
  rollup: unknown,
  links: { run: (id: number) => string; commit: string }
): HeadChecks | null {
  if (rollup === null) return { state: 'none', total: 0, partial: false, passed: 0, problems: [] }
  if (!isPlainObject(rollup) || !text(rollup['state']) || !ROLLUP_STATES.has(rollup['state']))
    return null
  const contexts = connection(rollup['contexts'])
  if (contexts === null) return null
  const reads: Read[] = []
  for (const node of contexts.nodes) {
    const read = checkOf(node)
    if (read === null) return null
    reads.push(read)
  }
  const has = (state: HeadCheckState): boolean => reads.some((each) => each.state === state)
  const passed = reads.filter((each) => each.state === 'passed').length
  const unsettled = reads.filter((each) => each.state !== 'passed' && each.state !== 'skipped')
  const verdict = rollup['state']
  const state: HeadChecks['state'] = has('failed')
    ? 'failing'
    : verdict === 'FAILURE' || verdict === 'ERROR'
      ? !contexts.more &&
        unsettled.length > 0 &&
        unsettled.every((each) => each.state === 'cancelled')
        ? 'cancelled'
        : 'unknown'
      : verdict === 'PENDING' || verdict === 'EXPECTED' || has('running')
        ? 'running'
        : passed > 0
          ? 'passing'
          : contexts.more
            ? 'unknown'
            : 'skipped'
  const problems = PROBLEM_ORDER.flatMap((each) =>
    reads.flatMap((read): HeadCheck[] =>
      read.state === each
        ? [
            {
              kind: read.kind,
              name: read.name,
              state: each,
              url: read.run === null ? links.commit : links.run(read.run)
            }
          ]
        : []
    )
  )
  return { state, total: contexts.total, partial: contexts.more, passed, problems }
}

/** Tags this app shows and links to: plain version-like names, nothing shaped like a credential. */
const SAFE_TAG = /^[A-Za-z0-9][A-Za-z0-9._+/-]{0,99}$/

/** GitHub's latest release, when it is published, not a draft nor a prerelease. */
function releaseOf(value: unknown, page: string): LatestRelease | null {
  if (!isPlainObject(value)) return null
  const { tagName, name, url, publishedAt, isDraft, isPrerelease } = value
  if (
    !text(tagName) ||
    !SAFE_TAG.test(tagName) ||
    githubText(tagName) !== tagName ||
    isDraft !== false ||
    isPrerelease !== false ||
    !date(publishedAt)
  )
    return null
  const expected = `${page}/releases/tag/${tagName}`
  return {
    tag: tagName,
    name: text(name) && name.trim() !== '' ? name.slice(0, 200) : tagName,
    publishedAt,
    url: url === expected ? expected : null
  }
}

/**
 * A repository's default branch, activity and latest release from its kept answer, or null when
 * the answer isn't one: another repository than `repository`, or fields in an unknown form. Links
 * are built for the account's `host` from what was checked, never taken from a check's provider.
 */
export function repositoryHealth(
  value: unknown,
  repository: string,
  host: string
): RepositoryHealth | null {
  if (!isPlainObject(value)) return null
  const { nameWithOwner, isArchived, hasIssuesEnabled, pullRequests, issues } = value
  if (
    !safeRepository(nameWithOwner) ||
    nameWithOwner.toLowerCase() !== repository.toLowerCase() ||
    typeof isArchived !== 'boolean' ||
    typeof hasIssuesEnabled !== 'boolean' ||
    !isPlainObject(pullRequests) ||
    !count(pullRequests['totalCount']) ||
    !isPlainObject(issues) ||
    !count(issues['totalCount'])
  )
    return null
  const page = `https://${host}/${nameWithOwner}`
  const ref = value['defaultBranchRef']
  let branch: RepositoryHealth['branch'] = null
  if (ref !== null && ref !== undefined) {
    if (!isPlainObject(ref) || !text(ref['name']) || ref['name'].length > 255) return null
    const target = ref['target']
    if (
      !isPlainObject(target) ||
      target['__typename'] !== 'Commit' ||
      !text(target['oid']) ||
      !/^[0-9a-f]{40}$/.test(target['oid']) ||
      !date(target['committedDate'])
    )
      return null
    const commit = `${page}/commit/${target['oid']}`
    const checks = headChecksOf(target['statusCheckRollup'] ?? null, {
      run: (id) => `${page}/actions/runs/${id}`,
      commit
    })
    if (checks === null) return null
    branch = {
      name: ref['name'],
      oid: target['oid'],
      committedAt: target['committedDate'],
      url: commit,
      checks
    }
  }
  return {
    repository: nameWithOwner,
    archived: isArchived,
    issuesEnabled: hasIssuesEnabled,
    openPullRequests: pullRequests['totalCount'],
    openIssues: issues['totalCount'],
    branch,
    release: releaseOf(value['latestRelease'], page)
  }
}
