import { open, realpath } from 'node:fs/promises'
import { basename, sep } from 'node:path'
import { mapWithConcurrency } from '../../shared/limited-concurrency'
import { isPlainObject } from '../../shared/plain-object'
import { findGh, type GhRun, runGh } from '../git/review'
import { featureBoundary } from '../settings/feature-context'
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

/**
 * {@link confirmationsQuery}'s answer, for the sources in the order asked: each one's confirmation
 * or why it has none, and null for one the answer doesn't settle (more fields than it holds, an
 * error GitHub doesn't explain), to be read on its own. Null as a whole when it isn't an answer, or
 * holds an error of no one repository's.
 */
export function parseConfirmations(
  json: string,
  sources: readonly TaskWorkflowSource[]
): (WorkflowConfirmation | null)[] | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const account = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(value) || !isPlainObject(data) || !isPlainObject(account)) return null
  const viewer = account['login']
  if (!safeLogin(viewer)) return null
  const refused = new Map<string, 'inaccessible' | 'unexplained'>()
  const errors = value['errors'] ?? []
  if (!Array.isArray(errors)) return null
  for (const error of errors) {
    const path: unknown = isPlainObject(error) ? error['path'] : null
    const alias: unknown = Array.isArray(path) ? path[0] : null
    if (!isPlainObject(error) || typeof alias !== 'string' || !/^r\d+$/.test(alias)) return null
    const denied = error['type'] === 'NOT_FOUND' || error['type'] === 'FORBIDDEN'
    if (denied || !refused.has(alias)) refused.set(alias, denied ? 'inaccessible' : 'unexplained')
  }
  return sources.map((source, index) => {
    const refusal = refused.get(`r${index}`)
    if (refusal === 'inaccessible') return inaccessible(source.host)
    if (refusal === 'unexplained') return null
    const page = fieldPageOf(viewer, data[`r${index}`])
    if (page === 'hidden') return hiddenFields(source)
    if (page === null) return null
    const mismatch = pageMismatch(page, source, null)
    if (mismatch !== null) return mismatch
    if (page.next !== null) return null
    const field = workflowField(page.fields, source.field)
    return 'problem' in field ? field : { field, viewer }
  })
}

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

/**
 * Why a shared request failed for every repository in it: no sign-in, the rate limit, or no answer
 * from the host. Null for a failure that may be one repository's doing (a server error, one GitHub
 * doesn't explain): it says nothing of the others, so each is read on its own.
 */
export function sharedFailure(run: GhRun, host: string): WorkflowProblem | null {
  const found = ghProblem(run, host)
  const everyones = found.problem === 'signed-out' || found.problem === 'unavailable'
  const serverError = !run.timedOut && /HTTP 5\d\d/i.test(`${run.stdout}\n${run.stderr}`)
  return run.exitCode !== 0 && everyones && !serverError ? found : null
}

/** One request for the sources, all of one host, `gh` and folder; null for those to read on their own. */
async function confirmBatch(
  batch: readonly LocatedSource[]
): Promise<(WorkflowConfirmation | null)[]> {
  const [first] = batch
  if (first === undefined) return []
  if (batch.length === 1) return [null]
  const { gh, cwd, source } = first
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
  // A repository GitHub refuses fails the request but leaves the others' answers.
  const answer = run.timedOut
    ? null
    : parseConfirmations(
        run.stdout,
        batch.map((each) => each.source)
      )
  if (answer !== null) return answer
  const problem = sharedFailure(run, source.host)
  return batch.map(() => problem)
}

const NO_GH: WorkflowProblem = {
  problem: 'no-gh',
  message: 'gh, the GitHub CLI, is not on your shell’s PATH.'
}

/** What GitHub confirmed of a source, with the `gh` its folder finds; or why it didn't. */
export type ConfirmedSource = { gh: string; field: WorkflowField; viewer: string } | WorkflowProblem

/** `work`'s answer, or `failed` for an unexpected failure, whose message could quote anything. */
async function orFailed<T>(work: Promise<T>, failed: T): Promise<T> {
  try {
    return await work
  } catch {
    // Tasks turned off meanwhile stops here.
    featureBoundary()
    return failed
  }
}

const UNREAD: WorkflowProblem = { problem: 'failed', message: 'The tasks couldn’t be read.' }

/**
 * Asks GitHub, read-only, for each source's signed-in account, repository and workflow field, in
 * the order given: together where they share a host and a `gh` that gives every folder the same
 * answer, and on its own for one a shared request leaves open.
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
  const settled = await mapWithConcurrency(
    confirmationBatches(located),
    CONFIRMATION_READS,
    async (batch) => {
      const confirmed = await orFailed(
        confirmBatch(batch),
        batch.map(() => UNREAD)
      )
      return batch.map((each, index) => ({ ...each, confirmed: confirmed[index] ?? null }))
    }
  )
  await mapWithConcurrency(settled.flat(), CONFIRMATION_READS, async (each) => {
    const { gh, cwd, source } = each
    const confirmed =
      each.confirmed ?? (await orFailed(resolveWorkflowField(gh, cwd, source), UNREAD))
    each.answer.confirmed = 'problem' in confirmed ? confirmed : { gh, ...confirmed }
  })
  return answers
}
