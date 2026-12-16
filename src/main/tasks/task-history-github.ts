import { isPlainObject } from '../../shared/plain-object'
import { HISTORY_PAGE, type HistoryScope } from '../../shared/task-history-api'
import { findGh, runGh } from '../git/review'
import {
  confirmedListings,
  readListedBody,
  repositoryId,
  stillEligible,
  TASK_NODE,
  taskOf,
  type TaskSources
} from './task-board'
import type { HistoryRead } from './task-history'
import type { HistorySource, HistorySources } from './task-history-session'
import { confirmationKey, type ListConfirmation } from './task-list-cache'
import { ghProblem, resolveWorkflowField, type WorkflowProblem } from './task-workflow'

/**
 * One page of a repository's DONE issues, newest updated first, closed ones too: the workflow
 * field decides what is completed. GitHub's search index isn't used: GraphQL doesn't document it,
 * it is capped at 1,000 results and lags behind edits.
 */
const HISTORY_QUERY = `query($owner:String!,$name:String!,$field:ID!,$first:Int!,$after:String){viewer{login}repository(owner:$owner,name:$name){nameWithOwner issues(first:$first,after:$after,orderBy:{field:UPDATED_AT,direction:DESC},filterBy:{states:[OPEN,CLOSED],issueFieldValues:[{fieldId:$field,singleSelectOptionValue:"DONE"}]}){totalCount pageInfo{hasNextPage endCursor}nodes{${TASK_NODE}}}}}`

/** GitHub's cursors are short opaque strings; anything else isn't one. */
const CURSOR = /^[\w+/=-]{1,512}$/

const UNKNOWN: WorkflowProblem = {
  problem: 'failed',
  message: 'GitHub answered in a form this app does not know.'
}

/**
 * HISTORY_QUERY's answer for the repository as confirmed: `reset` when another account or
 * repository answered, as History may then show nothing it read.
 */
export function parseHistoryPage(json: string, confirmation: ListConfirmation): HistoryRead {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return UNKNOWN
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const repository = isPlainObject(data) ? data['repository'] : null
  if (!isPlainObject(viewer) || !isPlainObject(repository)) return UNKNOWN
  if (viewer['login'] !== confirmation.viewer) return 'reset'
  const { owner, repo } = confirmation.source
  const name = repository['nameWithOwner']
  if (typeof name !== 'string' || name.toLowerCase() !== `${owner}/${repo}`.toLowerCase())
    return 'reset'
  const issues = repository['issues']
  if (!isPlainObject(issues) || !isPlainObject(issues['pageInfo'])) return UNKNOWN
  const { totalCount, nodes } = issues
  const { hasNextPage, endCursor } = issues['pageInfo']
  if (typeof totalCount !== 'number' || !Array.isArray(nodes) || typeof hasNextPage !== 'boolean')
    return UNKNOWN
  if (endCursor !== null && (typeof endCursor !== 'string' || !CURSOR.test(endCursor)))
    return UNKNOWN
  const tasks = nodes.flatMap((node) => {
    const task = taskOf(node, 'DONE', confirmation.field, confirmation.source)
    return task === null ? [] : [task]
  })
  const times = nodes.flatMap((node) => {
    const at = isPlainObject(node) ? node['updatedAt'] : null
    const ms = typeof at === 'string' ? Date.parse(at) : Number.NaN
    return Number.isNaN(ms) ? [] : [ms]
  })
  return {
    tasks,
    nodes: nodes.length,
    oldest: times.length === 0 ? null : Math.min(...times),
    total: totalCount,
    hasNextPage,
    endCursor
  }
}

const inScope = (projects: readonly string[], id: string, scope: HistoryScope): boolean =>
  scope.kind === 'tracked' || (scope.kind === 'workspace' ? projects.length > 0 : scope.id === id)

/**
 * A failure that says the account, its access or the settings History was opened under are gone:
 * History starts over. Any other (timeout, rate limit, an error GitHub didn't explain) fails only
 * that repository, to be confirmed again by Retry.
 */
const ending = (problem: WorkflowProblem): boolean =>
  problem.problem === 'signed-out' ||
  problem.problem === 'inaccessible' ||
  problem.problem === 'account-changed' ||
  problem.problem === 'no-field' ||
  problem.problem === 'ambiguous-field' ||
  problem.problem === 'unsupported-field'

/** The board's confirmation of the source, while it is the very one History was opened under. */
const confirmationOf = (source: HistorySource): ListConfirmation | null => {
  const listed = confirmedListings().get(source.repository.toLowerCase())
  return listed?.token === source.confirmation ? listed.confirmation : null
}

/**
 * History's way to GitHub: only repositories the latest board read listed, under the very
 * confirmation the renderer shows, while their folder or pin still names them. Every page is
 * checked for the confirmed account and repository; every answer is checked against the board's
 * confirmation again before it shows.
 */
export function historyGitHub(sources: TaskSources, home?: string): HistorySources {
  const named = async (each: readonly HistorySource[]): Promise<boolean> => {
    const now = await sources()
    for (const source of each) {
      const confirmation = confirmationOf(source)
      if (confirmation === null || !(await stillEligible(confirmation, now, home))) return false
    }
    // Confirmed anew while eligibility was checked: still the same.
    return each.every((source) => confirmationOf(source) !== null)
  }
  return {
    inScope: async (scope, listings) => {
      const picked: HistorySource[] = []
      for (const listing of listings) {
        const listed = confirmedListings().get(listing.id.toLowerCase())
        // The renderer shows a confirmation main no longer holds: History waits for the board.
        if (listed === undefined || listed.token !== listing.confirmation) return null
        const { confirmation } = listed
        const id = repositoryId(confirmation.source)
        if (!inScope(listed.projects, id, scope)) continue
        picked.push({
          repository: id,
          name: listed.name,
          projects: [...listed.projects],
          viewer: confirmation.viewer,
          field: confirmation.source.field,
          confirmation: listed.token
        })
      }
      return (await named(picked)) ? picked : null
    },
    readRound: async (reads) => {
      // One snapshot of the folders and pins for the round: each page is read only for a source
      // they still name, under the board's confirmation of it.
      const now = await sources()
      return Promise.all(
        reads.map(async ({ source, cursor }): Promise<HistoryRead> => {
          const confirmation = confirmationOf(source)
          if (confirmation === null || !(await stillEligible(confirmation, now, home)))
            return 'reset'
          const { root, field } = confirmation
          const host = confirmation.source.host
          const gh = await findGh(root)
          if (gh === null)
            return { problem: 'no-gh', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' }
          const run = await runGh(gh, root, [
            'api',
            'graphql',
            '--hostname',
            host,
            '-f',
            `owner=${confirmation.source.owner}`,
            '-f',
            `name=${confirmation.source.repo}`,
            '-f',
            `field=${field.id}`,
            '-F',
            `first=${HISTORY_PAGE}`,
            ...(cursor === null ? [] : ['-f', `after=${cursor}`]),
            '-f',
            `query=${HISTORY_QUERY}`
          ])
          if (run.exitCode !== 0) {
            const problem = ghProblem(run, host)
            // Lost access or a changed account ends History; any other failure waits for Retry.
            return ending(problem) ? 'reset' : problem
          }
          // The board confirmed it again meanwhile under something else: this page isn't History's.
          return confirmationOf(source) !== null
            ? parseHistoryPage(run.stdout, confirmation)
            : 'reset'
        })
      )
    },
    stillCurrent: named,
    reconfirm: async (source) => {
      const confirmation = confirmationOf(source)
      if (confirmation === null || !(await named([source]))) return 'reset'
      const gh = await findGh(confirmation.root)
      if (gh === null)
        return { problem: 'no-gh', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' }
      const resolved = await resolveWorkflowField(gh, confirmation.root, confirmation.source)
      if ('problem' in resolved) return ending(resolved) ? 'reset' : resolved
      // The very account, field and options History was opened under, and still the board's.
      const same =
        confirmationKey({ ...confirmation, viewer: resolved.viewer, field: resolved.field }) ===
        confirmationKey(confirmation)
      return same && confirmationOf(source) !== null ? 'confirmed' : 'reset'
    },
    readBody: async (source, task, holds) => {
      const confirmation = confirmationOf(source)
      if (confirmation === null)
        return { status: 'unavailable', message: 'Refresh the board, then open the task again.' }
      return readListedBody(
        { number: task.number, stage: 'DONE', updatedAt: task.updatedAt },
        confirmation,
        () => holds() && confirmationOf(source) !== null,
        sources,
        home
      )
    }
  }
}
