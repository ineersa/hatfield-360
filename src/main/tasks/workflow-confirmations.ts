import { open, realpath } from 'node:fs/promises'
import { basename, sep } from 'node:path'
import { mapWithConcurrency } from '../../shared/limited-concurrency'
import { isPlainObject } from '../../shared/plain-object'
import { findGh, type GhRun, runGh } from '../git/review'
import { featureBoundary } from '../settings/feature-context'
import { graphqlAnswer } from './graphql-answer'
import {
  fieldPageOf,
  ghProblem,
  hiddenFields,
  inaccessible,
  ISSUE_FIELDS,
  pageMismatch,
  resolveWorkflowField,
  safeLogin,
  type TaskWorkflowSource,
  type WorkflowConfirmation,
  type WorkflowField,
  workflowField,
  type WorkflowProblem
} from './task-workflow'

/** The repositories one request confirms at most. */
const CONFIRMATION_BATCH = 10

/** How many `gh` run at once. */
const CONFIRMATION_READS = 4

const confirmationsQuery = (repositories: number): string => {
  const indexes = Array.from({ length: repositories }, (_unused, index) => index)
  const variables = indexes.map((index) => `$o${index}:String!,$n${index}:String!`).join(',')
  const aliases = indexes
    .map((index) => `r${index}:repository(owner:$o${index},name:$n${index}){...confirmed}`)
    .join('')
  return `query(${variables}){viewer{login}${aliases}}fragment confirmed on Repository{nameWithOwner viewerCanSeeIssueFields issueFields(first:100){${ISSUE_FIELDS}}}`
}

/** A source with the `gh` and folder it is read with; requests are shared only where both are the same. */
export type LocatedSource = { source: TaskWorkflowSource; gh: string; cwd: string }

/** The sources in requests of at most {@link CONFIRMATION_BATCH}, each for one host, `gh` and folder. */
export function confirmationBatches<Located extends LocatedSource>(
  located: readonly Located[]
): Located[][] {
  const groups = new Map<string, Located[]>()
  for (const each of located) {
    const key = JSON.stringify([each.gh, each.cwd, each.source.host])
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [each])
    else group.push(each)
  }
  return [...groups.values()].flatMap((group) =>
    Array.from({ length: Math.ceil(group.length / CONFIRMATION_BATCH) }, (_unused, index) =>
      group.slice(index * CONFIRMATION_BATCH, (index + 1) * CONFIRMATION_BATCH)
    )
  )
}

/** A shared answer: the account that gave it, and each source's part of it in the order asked. */
export type SharedAnswer = {
  viewer: string
  /** Null for a part the answer leaves open (more fields than it holds, an error GitHub doesn't explain). */
  parts: (WorkflowConfirmation | null)[]
}

/**
 * {@link confirmationsQuery}'s answer for the sources; null when it can't be trusted (see
 * {@link graphqlAnswer}), holds an error of no one source's, or says nothing of any: the request
 * then failed for all of them alike.
 */
export function sharedAnswer(
  run: GhRun,
  sources: readonly TaskWorkflowSource[]
): SharedAnswer | null {
  const answer = graphqlAnswer(run)
  if (answer === null) return null
  const { data, errors } = answer
  const account = data['viewer']
  const viewer = isPlainObject(account) ? account['login'] : null
  if (!safeLogin(viewer)) return null
  const aliases = new Set(sources.map((_source, index) => `r${index}`))
  const refused = new Map<string, 'inaccessible' | 'unexplained'>()
  for (const { type, path } of errors) {
    const [alias] = path
    if (typeof alias !== 'string' || !aliases.has(alias)) return null
    const denied = type === 'NOT_FOUND' || type === 'FORBIDDEN'
    if (denied || !refused.has(alias)) refused.set(alias, denied ? 'inaccessible' : 'unexplained')
  }
  let said = false
  const parts = sources.map((source, index): WorkflowConfirmation | null => {
    const refusal = refused.get(`r${index}`)
    const page = refusal === undefined ? fieldPageOf(viewer, data[`r${index}`]) : null
    said ||= refusal === 'inaccessible' || page !== null
    if (refusal === 'inaccessible') return inaccessible(source.host)
    if (page === null) return null
    if (page === 'hidden') return hiddenFields(source)
    const mismatch = pageMismatch(page, source, null)
    if (mismatch !== null) return mismatch
    if (page.next !== null) return null
    const field = workflowField(page.fields, source.field)
    return 'problem' in field ? field : { field, viewer }
  })
  return said ? { viewer, parts } : null
}

/** Said alike for every source of a request that failed whole: nothing tells whose doing it was. */
const unconfirmed = (host: string): WorkflowProblem => ({
  problem: 'failed',
  message: `GitHub didn’t confirm the repositories on ${host}.`
})

/**
 * Why a shared request failed, for every source in it: no sign-in, the rate limit or no answer from
 * the host where gh says so itself, else {@link unconfirmed}. What it printed as an answer is not
 * looked at: one repository's refusal in it is never laid on the others.
 */
export function sharedFailure(run: GhRun, host: string): WorkflowProblem {
  if (run.exitCode === 0 && !run.timedOut) return unconfirmed(host)
  const found = ghProblem({ ...run, stdout: '' }, host)
  return found.problem === 'signed-out' || found.problem === 'unavailable'
    ? found
    : unconfirmed(host)
}

/** Whether a source's own read failed for what only concerns it: the others of its request may be read. */
export const onlyItsOwn = ({ problem }: WorkflowProblem): boolean =>
  problem === 'inaccessible' ||
  problem === 'no-field' ||
  problem === 'ambiguous-field' ||
  problem === 'unsupported-field'

/**
 * Whether `gh` is the program itself, which looks at its folder for nothing asked here (`gh api`
 * with the host named), rather than a wrapper script or a version manager's shim, which may start
 * another `gh`, or set another account's token, folder by folder.
 */
export async function ignoresFolder(gh: string): Promise<boolean> {
  try {
    const file = await realpath(gh)
    if (basename(file) !== 'gh' || [gh, file].some((path) => path.split(sep).includes('shims')))
      return false
    const handle = await open(file)
    try {
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(2), 0, 2, 0)
      return bytesRead === 2 && buffer.toString('latin1') !== '#!'
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}

/** One request for the sources, all of one host, `gh` and folder; a lone one is read on its own. */
async function confirmBatch(
  batch: readonly [LocatedSource, ...LocatedSource[]]
): Promise<SharedAnswer | WorkflowConfirmation> {
  const [{ gh, cwd, source }] = batch
  if (batch.length === 1) return resolveWorkflowField(gh, cwd, source)
  const run = await runGh(gh, cwd, [
    'api',
    'graphql',
    '--hostname',
    source.host,
    // -f passes text as is; -F would read a value starting with @ as a file.
    ...batch.flatMap((each, index) => [
      '-f',
      `o${index}=${each.source.owner}`,
      '-f',
      `n${index}=${each.source.repo}`
    ]),
    '-f',
    `query=${confirmationsQuery(batch.length)}`
  ])
  return (
    sharedAnswer(
      run,
      batch.map((each) => each.source)
    ) ?? sharedFailure(run, source.host)
  )
}

const NO_GH: WorkflowProblem = {
  problem: 'no-gh',
  message: 'gh, the GitHub CLI, is not on your shell’s PATH.'
}

/** What GitHub confirmed of a source, with the `gh` its folder finds; or why it didn't. */
export type ConfirmedSource = { gh: string; field: WorkflowField; viewer: string } | WorkflowProblem

/** `work`'s answer, or `failed` for an unexpected failure, whose message could quote anything. */
async function orFailed<T, F>(work: Promise<T>, failed: F): Promise<T | F> {
  try {
    return await work
  } catch {
    // Tasks turned off meanwhile stops here.
    featureBoundary()
    return failed
  }
}

const ACCOUNT_CHANGED: WorkflowProblem = {
  problem: 'account-changed',
  message: 'The signed-in gh account changed while the tasks were read.'
}

const UNREAD: WorkflowProblem = { problem: 'failed', message: 'The tasks couldn’t be read.' }

/**
 * Asks GitHub, read-only, for each source's signed-in account, repository and workflow field, in
 * the order given: together where they share a host and a `gh` that gives every folder the same
 * answer. A source a trusted shared answer leaves open is read once on its own, for the account
 * that answer was; the first such read to fail for more than its own source ends those of its
 * request. A shared request that fails whole is followed by none.
 */
export async function confirmSources<Asked extends { root: string; source: TaskWorkflowSource }>(
  sources: readonly Asked[],
  home: string
): Promise<{ asked: Asked; confirmed: ConfirmedSource }[]> {
  const answers = sources.map((asked): { asked: Asked; confirmed: ConfirmedSource } => ({
    asked,
    confirmed: NO_GH
  }))
  const found = await mapWithConcurrency(sources, CONFIRMATION_READS, async ({ root }) => {
    const gh = await orFailed(findGh(root), null)
    return gh === null ? null : { gh, cwd: (await ignoresFolder(gh)) ? home : root }
  })
  const located = answers.flatMap((answer, index) => {
    const context = found[index]
    return context ? [{ ...context, source: answer.asked.source, answer }] : []
  })
  type Located = (typeof located)[number]
  const settle = ({ gh, answer }: Located, confirmed: WorkflowConfirmation): void => {
    answer.confirmed = 'problem' in confirmed ? confirmed : { gh, ...confirmed }
  }
  const unsettled = await mapWithConcurrency(
    confirmationBatches(located),
    CONFIRMATION_READS,
    async (batch) => {
      const [first, ...rest] = batch
      if (first === undefined) return []
      const confirmed = await orFailed(confirmBatch([first, ...rest]), UNREAD)
      if (!('parts' in confirmed)) {
        for (const each of batch) settle(each, confirmed)
        return []
      }
      const request = { viewer: confirmed.viewer, ended: false }
      return batch.flatMap((each, index) => {
        const part = confirmed.parts[index] ?? null
        if (part !== null) settle(each, part)
        return part === null ? [{ each, request }] : []
      })
    }
  )
  await mapWithConcurrency(unsettled.flat(), CONFIRMATION_READS, async ({ each, request }) => {
    const { gh, cwd, source } = each
    if (request.ended) {
      settle(each, unconfirmed(source.host))
      return
    }
    const read: WorkflowConfirmation = await orFailed(resolveWorkflowField(gh, cwd, source), UNREAD)
    const confirmed =
      read.viewer === undefined || read.viewer === request.viewer ? read : ACCOUNT_CHANGED
    if ('problem' in confirmed && !onlyItsOwn(confirmed)) request.ended = true
    settle(each, confirmed)
  })
  return answers
}
