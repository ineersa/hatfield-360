import { isPlainObject } from '../../shared/plain-object'
import type {
  HeadCheck,
  HeadChecks,
  LatestRelease,
  RepositoryHealth
} from '../../shared/repository-health-api'
import {
  type CheckState,
  checksVerdict,
  ROLLUP_STATES,
  runState,
  statusState
} from './check-evidence'
import { githubText, safeRepository } from './github-text'
import { connection, kept, knownLogin, type Shape } from './pull-request-attention'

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

/** A repository's answer cut to the fields asked for, texts made safe; null when there is none. */
const keptRepository = (value: unknown): Record<string, unknown> | null => {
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
  if (
    !isPlainObject(data) ||
    !isPlainObject(viewer) ||
    typeof viewer['login'] !== 'string' ||
    !knownLogin(viewer['login'])
  )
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

/** A date as GitHub gives it: day, time and `Z` or an offset. */
const DATE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|([+-])(\d{2}):(\d{2}))$/

/**
 * A date as GitHub gives it, in one form; null when it isn't one, or isn't a real moment:
 * `Date.parse` rolls an impossible day or hour over (February 30 reads as March 2).
 */
function dateOf(value: unknown): string | null {
  const match = text(value) ? DATE.exec(value) : null
  const time = text(value) ? Date.parse(value) : Number.NaN
  if (match === null || Number.isNaN(time)) return null
  const [, day, hours, minutes, seconds = '00', sign, offsetHours = '0', offsetMinutes = '0'] =
    match
  const offset = (sign === '-' ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes))
  const written = new Date(time + offset * 60_000).toISOString()
  return written.startsWith(`${day}T${hours}:${minutes}:${seconds}`)
    ? new Date(time).toISOString()
    : null
}

/** Most pressing first: the order the checks that didn't pass are listed in. */
const PROBLEM_ORDER: readonly HeadCheck['state'][] = ['failed', 'cancelled', 'unknown', 'running']

type Read = { kind: HeadCheck['kind']; name: string; state: CheckState; run: number | null }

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
    const state = runState(conclusion, status === 'COMPLETED')
    return { kind: run === null ? 'check' : 'actions', name, state, run }
  }
  if (node['__typename'] === 'StatusContext') {
    const { context, state } = node
    if (!text(context) || !text(state)) return null
    return { kind: 'status', name: context, state: statusState(state), run: null }
  }
  return null
}

const STORED_STATUS: Partial<Record<CheckState, string>> = {
  passed: 'SUCCESS',
  failed: 'FAILURE',
  running: 'PENDING'
}
const STORED_CONCLUSION: Partial<Record<CheckState, string>> = {
  passed: 'SUCCESS',
  failed: 'FAILURE',
  cancelled: 'CANCELLED',
  skipped: 'SKIPPED'
}

/** A check as stored: its state in the one form that reads back as it. */
function storedCheck(read: Read): Record<string, unknown> {
  if (read.kind === 'status')
    return {
      __typename: 'StatusContext',
      context: read.name,
      state: STORED_STATUS[read.state] ?? 'UNKNOWN'
    }
  return {
    __typename: 'CheckRun',
    name: read.name,
    status: read.state === 'running' ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion: STORED_CONCLUSION[read.state] ?? null,
    checkSuite: { workflowRun: read.run === null ? null : { databaseId: read.run } }
  }
}

type HeadRead = { checks: HeadChecks; stored: Record<string, unknown> | null }

/**
 * HEAD's checks by the rollup GitHub keeps for the commit now ({@link checksVerdict}), with the
 * rollup as stored; null when it isn't in a form this app knows.
 */
function headChecksOf(
  rollup: unknown,
  links: { run: (id: number) => string; commit: string }
): HeadRead | null {
  if (rollup === null)
    return {
      checks: { state: 'none', total: 0, partial: false, passed: 0, problems: [] },
      stored: null
    }
  if (!isPlainObject(rollup) || !text(rollup['state']) || !ROLLUP_STATES.has(rollup['state']))
    return null
  const contexts = connection(rollup['contexts'])
  if (contexts === null || !count(contexts.total)) return null
  const reads: Read[] = []
  for (const node of contexts.nodes) {
    const read = checkOf(node)
    if (read === null) return null
    reads.push(read)
  }
  const problems = PROBLEM_ORDER.flatMap((each) =>
    reads.flatMap((read): HeadCheck[] =>
      read.state === each
        ? [
            {
              kind: read.kind,
              name: read.name,
              state: each,
              url: read.run === null ? links.commit : links.run(read.run),
              run: read.run
            }
          ]
        : []
    )
  )
  return {
    checks: {
      state: checksVerdict(
        rollup['state'],
        reads.map((each) => each.state),
        !contexts.more
      ),
      total: contexts.total,
      partial: contexts.more,
      passed: reads.filter((each) => each.state === 'passed').length,
      problems
    },
    stored: {
      state: rollup['state'],
      contexts: { totalCount: contexts.total, nodes: reads.map(storedCheck) }
    }
  }
}

/**
 * Tags this app shows and links to: plain version-like names, no `..` or empty path part, nothing
 * shaped like a credential.
 */
const safeTag = (tag: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}(\/[A-Za-z0-9][A-Za-z0-9._+-]{0,99})*$/.test(tag) &&
  tag.length <= 100 &&
  !tag.includes('..') &&
  githubText(tag) === tag

/**
 * A release of the repository whose page is `page`, when it is published (not a draft, with a
 * date), its prerelease status given and its tag safe; its link only when it is the one expected.
 */
export function publishedRelease(
  value: unknown,
  page: string
): (LatestRelease & { prerelease: boolean }) | null {
  if (!isPlainObject(value)) return null
  const { tagName, name, url, isDraft, isPrerelease } = value
  const publishedAt = dateOf(value['publishedAt'])
  if (
    !text(tagName) ||
    !safeTag(tagName) ||
    isDraft !== false ||
    typeof isPrerelease !== 'boolean' ||
    publishedAt === null
  )
    return null
  const expected = `${page}/releases/tag/${tagName}`
  return {
    tag: tagName,
    name: text(name) && name.trim() !== '' ? name.slice(0, 200) : tagName,
    publishedAt,
    url: url === expected ? expected : null,
    prerelease: isPrerelease
  }
}

/** GitHub's latest release, when it is published, not a draft nor a prerelease, and its tag safe. */
function releaseOf(value: unknown, page: string): LatestRelease | null {
  const release = publishedRelease(value, page)
  if (release === null || release.prerelease) return null
  return {
    tag: release.tag,
    name: release.name,
    publishedAt: release.publishedAt,
    url: release.url
  }
}

/** A repository's health and its answer as stored, both from what was checked of it. */
function healthRead(
  value: unknown,
  repository: string,
  host: string
): { health: RepositoryHealth; stored: Record<string, unknown> } | null {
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
  let storedRef: Record<string, unknown> | null = null
  if (ref !== null && ref !== undefined) {
    if (!isPlainObject(ref) || !text(ref['name']) || ref['name'].length > 255) return null
    const target = ref['target']
    const committedAt = isPlainObject(target) ? dateOf(target['committedDate']) : null
    if (
      !isPlainObject(target) ||
      target['__typename'] !== 'Commit' ||
      !text(target['oid']) ||
      !/^[0-9a-f]{40}$/.test(target['oid']) ||
      committedAt === null
    )
      return null
    const oid = target['oid']
    const commit = `${page}/commit/${oid}`
    const head = headChecksOf(target['statusCheckRollup'] ?? null, {
      run: (id) => `${page}/actions/runs/${id}`,
      commit
    })
    if (head === null) return null
    branch = { name: ref['name'], oid, committedAt, url: commit, checks: head.checks }
    storedRef = {
      name: ref['name'],
      target: {
        __typename: 'Commit',
        oid,
        committedDate: committedAt,
        statusCheckRollup: head.stored
      }
    }
  }
  const release = releaseOf(value['latestRelease'], page)
  return {
    health: {
      repository: nameWithOwner,
      archived: isArchived,
      issuesEnabled: hasIssuesEnabled,
      openPullRequests: pullRequests['totalCount'],
      openIssues: issues['totalCount'],
      branch,
      release
    },
    stored: {
      nameWithOwner,
      isArchived,
      hasIssuesEnabled,
      pullRequests: { totalCount: pullRequests['totalCount'] },
      issues: { totalCount: issues['totalCount'] },
      defaultBranchRef: storedRef,
      latestRelease:
        release === null
          ? null
          : {
              tagName: release.tag,
              name: release.name,
              url: release.url,
              publishedAt: release.publishedAt,
              isDraft: false,
              isPrerelease: false
            }
    }
  }
}

/**
 * A repository's default branch, activity and latest release from its answer, or null when the
 * answer isn't one: another repository than `repository`, or fields in an unknown form. Links are
 * built for the account's `host` from what was checked, never taken from a check's provider.
 */
export const repositoryHealth = (
  value: unknown,
  repository: string,
  host: string
): RepositoryHealth | null => healthRead(value, repository, host)?.health ?? null

/**
 * The answer as it is stored and sent nowhere else: only what {@link repositoryHealth} accepted,
 * rebuilt from it. A release dropped as unsafe isn't kept, nor a link that wasn't the expected
 * one, nor any state, date or field in another form. Null when it isn't an answer.
 */
export const storedAnswer = (
  value: unknown,
  repository: string,
  host: string
): Record<string, unknown> | null =>
  healthRead(keptRepository(value), repository, host)?.stored ?? null
