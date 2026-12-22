import { homedir } from 'node:os'
import { basename } from 'node:path'
import { mapWithConcurrency } from '../../shared/limited-concurrency'
import { isPlainObject } from '../../shared/plain-object'
import {
  ACTIVE_STAGES,
  RECENT_DONE_LIMIT,
  type StageTasks,
  type Task,
  TASK_STAGE_LIMIT,
  type TaskBoard,
  type TaskBoardRequest,
  type TaskDetailsRequest,
  type TaskDetailsResult,
  type TaskProjectOrigin,
  type TaskPullRequest,
  type TaskRepository,
  type UnconfiguredProject,
  WORKFLOW_STAGES,
  type WorkflowStage
} from '../../shared/task-board-api'
import { findGh, runGh } from '../git/review'
import { credentialFreeText } from '../github/github-text'
import { featureBoundary } from '../settings/feature-context'
import {
  type ListConfirmation,
  type ListPart,
  type Reread,
  confirmationKey,
  confirmationToken,
  fresh,
  listUse,
  taskListCache
} from './task-list-cache'
import { taskLaunchPrompt } from './task-launch-prompt'
import {
  ghProblem,
  otherOptions,
  resolveWorkflowField,
  type TaskWorkflowSource,
  taskWorkflowSource,
  type WorkflowField,
  type WorkflowProblem,
  safeLogin,
  workflowStageOf
} from './task-workflow'

/** GraphQL aliases can't hold dashes. */
const STAGE_ALIASES: Record<WorkflowStage, string> = {
  TODO: 'todo',
  'IN-PROGRESS': 'inProgress',
  'CODE-REVIEW': 'codeReview',
  DONE: 'done'
}

const stageSelection = (stage: WorkflowStage): string =>
  `${STAGE_ALIASES[stage]}:issues(first:$first,orderBy:{field:UPDATED_AT,direction:DESC},filterBy:{states:[OPEN,CLOSED],issueFieldValues:[{fieldId:$field,singleSelectOptionValue:"${stage}"}]}){...stage}`

const FIELD_VALUES = `issueFieldValues(first:50){pageInfo{hasNextPage}nodes{...on IssueFieldSingleSelectValue{name optionId field{...on IssueFieldSingleSelect{id}}}}}`

/** What the board lists of an issue (taskOf's input): no body. */
export const TASK_NODE = `number title state updatedAt author{login}assignees(first:10){nodes{login}}${FIELD_VALUES}closedByPullRequestsReferences(first:5,includeClosedPrs:true){nodes{number url state}}linkedBranches(first:5){nodes{ref{name}}}`

/** The stages each list holds. */
const LIST_STAGES: Record<ListPart, readonly WorkflowStage[]> = {
  active: ACTIVE_STAGES,
  done: ['DONE']
}

/** The most tasks each list reads per stage. */
const LIST_LIMITS: Record<ListPart, number> = { active: TASK_STAGE_LIMIT, done: RECENT_DONE_LIMIT }

/**
 * A list's stages' most recently updated issues in one request: closed ones too, as a closed
 * issue can still be in review. No body: GitHub has no field holding a bounded part of it, so the
 * body is read only when a task's details open.
 */
const tasksQuery = (part: ListPart): string =>
  `query($owner:String!,$name:String!,$field:ID!,$first:Int!){viewer{login}repository(owner:$owner,name:$name){nameWithOwner ${LIST_STAGES[part].map(stageSelection).join('')}}}fragment stage on IssueConnection{totalCount nodes{${TASK_NODE}}}`

const TASKS_QUERIES: Record<ListPart, string> = {
  active: tasksQuery('active'),
  done: tasksQuery('done')
}

/** One issue's body, with what proves it is the task asked for. */
const TASK_DETAILS_QUERY = `query($owner:String!,$name:String!,$number:Int!){viewer{login}repository(owner:$owner,name:$name){nameWithOwner issue(number:$number){number body updatedAt ${FIELD_VALUES}}}}`

const EXCERPT_LENGTH = 200

/** Markdown inline syntax reduced to its text. */
const plainText = (line: string): string =>
  line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * The body's first paragraph of prose as plain text, cut at a word near EXCERPT_LENGTH: headings,
 * code, tables, comments and rules are passed over; a list item reads as its text.
 */
export function taskExcerpt(body: string): string {
  const paragraph: string[] = []
  let skipping: 'fence' | 'comment' | null = null
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim()
    if (skipping === 'fence') {
      if (/^(```|~~~)/.test(line)) skipping = null
      continue
    }
    if (skipping === 'comment') {
      if (line.includes('-->')) skipping = null
      continue
    }
    const fence = /^(```|~~~)/.test(line)
    const comment = line.startsWith('<!--')
    if (fence || comment || line === '' || /^(#|\||[-*_]{3,}$)/.test(line)) {
      if (paragraph.length > 0) break
      if (fence) skipping = 'fence'
      else if (comment && !line.includes('-->')) skipping = 'comment'
      continue
    }
    const text = plainText(
      line.replace(/^(>\s*)+/, '').replace(/^([-*+]|\d+[.)])\s+(\[.\]\s+)?/, '')
    )
    if (text !== '') paragraph.push(text)
  }
  const whole = paragraph.join(' ')
  if (whole.length <= EXCERPT_LENGTH) return whole
  const cut = whole.slice(0, EXCERPT_LENGTH)
  const space = cut.lastIndexOf(' ')
  return `${(space > EXCERPT_LENGTH / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`
}

const text = (value: unknown): value is string => typeof value === 'string'

const logins = (connection: unknown): string[] => {
  const nodes = isPlainObject(connection) ? connection['nodes'] : null
  return Array.isArray(nodes)
    ? nodes.flatMap((node) => (isPlainObject(node) && text(node['login']) ? [node['login']] : []))
    : []
}

const nodesOf = (connection: unknown): unknown[] => {
  const nodes = isPlainObject(connection) ? connection['nodes'] : null
  return Array.isArray(nodes) ? nodes : []
}

/** A pull request link GitHub gave, kept only when it is one of the host's pull request pages. */
function pullRequestOf(value: unknown, host: string): TaskPullRequest | null {
  if (!isPlainObject(value)) return null
  const { number, url, state } = value
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || !text(url)) return null
  if (state !== 'OPEN' && state !== 'CLOSED' && state !== 'MERGED') return null
  const page = new RegExp(
    `^https://${host.replace(/\./g, '\\.')}/[\\w.-]+/[\\w.-]+/pull/${number}$`
  )
  return page.test(url) && credentialFreeText(url) === url ? { number, url, state } : null
}

/** A branch name kept as written: one with hidden characters or a credential's shape isn't shown. */
const safeBranch = (value: unknown): value is string =>
  text(value) &&
  value.length <= 255 &&
  !/[\p{Cc}\p{Cf}]/u.test(value) &&
  credentialFreeText(value) === value

/** A repository's https address, for issue links built here rather than taken from an answer. */
const repositoryUrl = (source: TaskWorkflowSource): string =>
  `https://${source.host}/${source.owner}/${source.repo}`

/** A task's canonical GitHub issue page, built only from validated source fields and issue number. */
const issueUrl = (source: TaskWorkflowSource, number: number): string =>
  `${repositoryUrl(source)}/issues/${number}`

/**
 * Whether issue field values put the issue in the stage. With more values than were read, the
 * stage's may be among the rest: the stage asked for stands.
 */
function inStage(values: unknown, field: WorkflowField, stage: WorkflowStage): boolean {
  const read = workflowStageOf(values, field)
  const more =
    isPlainObject(values) &&
    isPlainObject(values['pageInfo']) &&
    values['pageInfo']['hasNextPage'] === true
  return read === stage || (read === null && more)
}

/** An issue as the board shows it, when it is one in the stage asked for; else null. */
export function taskOf(
  node: unknown,
  stage: WorkflowStage,
  field: WorkflowField,
  source: TaskWorkflowSource
): Task | null {
  if (!isPlainObject(node)) return null
  const { number, title, state, updatedAt, author } = node
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return null
  if (!text(title) || !text(updatedAt) || Number.isNaN(Date.parse(updatedAt))) return null
  // The filter chose it by this stage; an issue moved meanwhile is left for the next read.
  if (!inStage(node['issueFieldValues'], field, stage)) return null
  return {
    number,
    title: credentialFreeText(title),
    excerpt: '',
    url: issueUrl(source, number),
    closed: state === 'CLOSED',
    updatedAt,
    stage,
    author: isPlainObject(author) && safeLogin(author['login']) ? author['login'] : null,
    assignees: logins(node['assignees']).filter(safeLogin),
    pullRequests: nodesOf(node['closedByPullRequestsReferences']).flatMap((each) => {
      const pullRequest = pullRequestOf(each, source.host)
      return pullRequest === null ? [] : [pullRequest]
    }),
    branches: nodesOf(node['linkedBranches']).flatMap((each) =>
      isPlainObject(each) && isPlainObject(each['ref']) && safeBranch(each['ref']['name'])
        ? [each['ref']['name']]
        : []
    )
  }
}

/** Done when it wasn't asked for. */
const UNREAD: StageTasks = { read: false, tasks: [], total: 0, dropped: 0 }

/**
 * A list query's answer: the account that read it, the repository that answered and its stages'
 * tasks; null when it isn't one.
 */
export function parseTasks(
  json: string,
  field: WorkflowField,
  source: TaskWorkflowSource,
  part: ListPart
): {
  viewer: string
  repository: string
  stages: Partial<Record<WorkflowStage, StageTasks>>
} | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const repository = isPlainObject(data) ? data['repository'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(repository) || !isPlainObject(viewer) || !safeLogin(viewer['login']))
    return null
  if (!text(repository['nameWithOwner'])) return null
  const stages: Partial<Record<WorkflowStage, StageTasks>> = {}
  for (const stage of LIST_STAGES[part]) {
    const connection = repository[STAGE_ALIASES[stage]]
    if (!isPlainObject(connection) || typeof connection['totalCount'] !== 'number') return null
    if (!Array.isArray(connection['nodes'])) return null
    const tasks = connection['nodes'].flatMap((node) => {
      const task = taskOf(node, stage, field, source)
      return task === null ? [] : [task]
    })
    stages[stage] = {
      read: true,
      tasks,
      total: Math.max(connection['totalCount'], connection['nodes'].length),
      dropped: connection['nodes'].length - tasks.length
    }
  }
  return { viewer: viewer['login'], repository: repository['nameWithOwner'], stages }
}

type StageLists = Partial<Record<WorkflowStage, StageTasks>>

const stagesOf = (lists: StageLists): [WorkflowStage, StageTasks][] =>
  WORKFLOW_STAGES.flatMap((stage) => {
    const tasks = lists[stage]
    return tasks === undefined ? [] : [[stage, tasks]]
  })

/**
 * The stages of lists read at different times with each issue in one stage only: an issue moved
 * between them stays where its latest version puts it or, for the same version, the list read
 * last. A stage that loses an issue counts one fewer on GitHub, as it holds one fewer now.
 */
export function settledStages(
  lists: readonly { stages: StageLists; readAt: number }[]
): StageLists {
  const where = new Map<number, { stage: WorkflowStage; updatedAt: number; readAt: number }>()
  for (const list of lists)
    for (const [stage, { tasks }] of stagesOf(list.stages))
      for (const task of tasks) {
        const updatedAt = Date.parse(task.updatedAt)
        const held = where.get(task.number)
        if (
          held === undefined ||
          updatedAt > held.updatedAt ||
          (updatedAt === held.updatedAt && list.readAt > held.readAt)
        )
          where.set(task.number, { stage, updatedAt, readAt: list.readAt })
      }
  const settled: StageLists = {}
  for (const list of lists)
    for (const [stage, tasks] of stagesOf(list.stages)) {
      const kept = tasks.tasks.filter((task) => where.get(task.number)?.stage === stage)
      const moved = tasks.tasks.length - kept.length
      settled[stage] = { ...tasks, tasks: kept, total: Math.max(tasks.total - moved, kept.length) }
    }
  return settled
}

export const repositoryId = (source: TaskWorkflowSource): string =>
  `${source.host === 'github.com' ? '' : `${source.host}/`}${source.owner}/${source.repo}`

/** A repository added to Tasks with its workflow field, for the account (`viewer`) it was added for. */
export type AddedTaskSource = {
  source: TaskWorkflowSource
  viewer: string
  origin: TaskProjectOrigin
}

type Configured = {
  source: TaskWorkflowSource
  root: string
  projects: string[]
  added: TaskRepository['added']
  /** The only account its tasks may be read as: a repository's added for one, no workspace naming it. */
  viewer: string | null
}

const boardLists = taskListCache()

/** The board the latest read remembered, reused while what it was read from is the same. */
let latest: { board: TaskBoard; from: string; done: boolean; at: number } | null = null

/** A change of the lists, refused to work of a Tasks run turned off since it began, failures included. */
const guarded =
  <A extends unknown[], R>(change: (...args: A) => R) =>
  (...args: A): R => {
    featureBoundary()
    return change(...args)
  }

/** The board's lists of every repository, in memory only. */
const cache = {
  ...boardLists,
  store: guarded(boardLists.store),
  drop: guarded((repository: string) => {
    // A repository's lists dropped, the board showing them isn't reused either.
    latest = null
    boardLists.drop(repository)
  }),
  keepOnly: guarded(boardLists.keepOnly),
  keepRepositories: guarded(boardLists.keepRepositories)
}

/** List reads under way, by confirmation and list: one read answers every board read asking. */
const reading = new Map<string, Promise<ListRead>>()

type ListRead =
  | { stages: Partial<Record<WorkflowStage, StageTasks>>; readAt: number; expired: boolean }
  | WorkflowProblem

/** A failure that says nothing of the account or its access: the lists read before it may stay. */
const passing = (problem: WorkflowProblem): boolean => problem.problem === 'unavailable'

async function readList(
  gh: string,
  confirmation: ListConfirmation,
  part: ListPart,
  reread: Reread
): Promise<ListRead> {
  const id = repositoryId(confirmation.source)
  const key = confirmationKey(confirmation)
  const kept = cache.get(id, part)
  const use = listUse(kept, key, Date.now(), reread)
  if (use !== 'read' && kept !== undefined)
    return { stages: kept.stages, readAt: kept.readAt, expired: use === 'expired' }
  // A read begun before the lists were dropped serves no read asked after.
  const slot = JSON.stringify([key, part, cache.epoch(id)])
  const running = reading.get(slot)
  if (running !== undefined) return running
  const read = (async (): Promise<ListRead> => {
    const ticket = cache.begin(id)
    const { source, field, root } = confirmation
    const run = await runGh(gh, root, [
      'api',
      'graphql',
      '--hostname',
      source.host,
      '-f',
      `owner=${source.owner}`,
      '-f',
      `name=${source.repo}`,
      '-f',
      `field=${field.id}`,
      '-F',
      `first=${LIST_LIMITS[part]}`,
      '-f',
      `query=${TASKS_QUERIES[part]}`
    ])
    if (run.exitCode !== 0) {
      const problem = ghProblem(run, source.host)
      if (!passing(problem)) cache.drop(id)
      return problem
    }
    const parsed = parseTasks(run.stdout, field, source, part)
    if (parsed === null) {
      cache.drop(id)
      return { problem: 'failed', message: 'GitHub answered in a form this app does not know.' }
    }
    // The tasks are the confirmed account's and repository's: a switch or a redirect isn't mixed in.
    if (parsed.viewer !== confirmation.viewer) {
      cache.drop(id)
      return {
        problem: 'account-changed',
        message: 'The signed-in gh account changed while the tasks were read.'
      }
    }
    if (parsed.repository.toLowerCase() !== `${source.owner}/${source.repo}`.toLowerCase()) {
      cache.drop(id)
      return {
        problem: 'inaccessible',
        message: `${source.owner}/${source.repo} answers under another name; update the configured repository.`
      }
    }
    const readAt = Date.now()
    if (cache.store(id, part, ticket, { confirmation: key, stages: parsed.stages, readAt }))
      return { stages: parsed.stages, readAt, expired: false }
    // Dropped or read again meanwhile: what it read is no longer the confirmed list.
    const newer = cache.get(id, part)
    return newer !== undefined && newer.confirmation === key
      ? { stages: newer.stages, readAt: newer.readAt, expired: false }
      : { problem: 'failed', message: 'The tasks changed while they were read; refresh the board.' }
  })().finally(() => reading.delete(slot))
  reading.set(slot, read)
  return read
}

/** The confirmation a repository's read reached: its lists', or a passing failure's after it. */
type RepositoryRead = { repository: TaskRepository; confirmation: ListConfirmation | null }

async function readRepository(
  configured: Configured,
  name: string,
  request: TaskBoardRequest
): Promise<RepositoryRead> {
  const { source, root, projects, added } = configured
  const id = repositoryId(source)
  const base = { id, name, url: repositoryUrl(source), field: source.field, projects, added }
  const problem = (
    found: WorkflowProblem,
    viewer: string | null,
    reached: ListConfirmation | null = null
  ): RepositoryRead => ({
    repository: {
      ...base,
      status: 'problem',
      ...found,
      viewer,
      confirmation: reached === null ? null : confirmationToken(reached)
    },
    confirmation: reached
  })
  const gh = await findGh(root)
  if (gh === null) {
    cache.drop(id)
    return problem(
      { problem: 'no-gh', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' },
      null
    )
  }
  const resolved = await resolveWorkflowField(gh, root, source)
  if ('problem' in resolved) {
    // Its lists are shown only as confirmed: unconfirmed, they go.
    cache.drop(id)
    return problem(resolved, null)
  }
  const { viewer } = resolved
  if (configured.viewer !== null && viewer !== configured.viewer) {
    cache.drop(id)
    return problem(
      {
        problem: 'account-changed',
        message: 'It was added for another gh account than the one signed in now.'
      },
      null
    )
  }
  const confirmation: ListConfirmation = {
    root,
    source,
    addedViewer: configured.viewer,
    viewer,
    field: resolved.field
  }
  cache.keepOnly(id, confirmationKey(confirmation))
  const parts: ListPart[] = request.done ? ['active', 'done'] : ['active']
  const lists = await Promise.all(
    parts.map((part) => readList(gh, confirmation, part, request.reread))
  )
  const problems = lists.flatMap((list) => ('problem' in list ? [list] : []))
  // A passing failure of one list doesn't hide the other's lost access or account.
  const failed = problems.find((each) => !passing(each)) ?? problems[0]
  if (failed !== undefined)
    return passing(failed)
      ? problem(failed, viewer, confirmation)
      : problem(failed, failed.problem === 'account-changed' ? null : viewer)
  const read = lists.flatMap((list) => ('problem' in list ? [] : [list]))
  const stages = settledStages(read)
  const { TODO, DONE } = stages
  const inProgress = stages['IN-PROGRESS']
  const codeReview = stages['CODE-REVIEW']
  if (!TODO || !inProgress || !codeReview)
    return problem(
      { problem: 'failed', message: 'GitHub answered in a form this app does not know.' },
      viewer
    )
  return {
    repository: {
      ...base,
      status: 'listed',
      viewer,
      confirmation: confirmationToken(confirmation),
      stages: { TODO, 'IN-PROGRESS': inProgress, 'CODE-REVIEW': codeReview, DONE: DONE ?? UNREAD },
      listedAt: new Date(Math.min(...read.map((list) => list.readAt))).toISOString(),
      expired: read.some((list) => list.expired),
      otherOptions: otherOptions(resolved.field).map(credentialFreeText)
    },
    confirmation
  }
}

/** An added project's identity on the board: the repository and the account it was added for. */
const addedKey = (id: string, viewer: string): string => `${id.toLowerCase()} ${viewer}`

/**
 * The board with only what the projects added now (`current`, for gh's signed-in accounts asked
 * again once the board was read) let it show: a repository read only as added is dropped, name and
 * all, unless it is still added, with that field, for the account the read confirmed, or, when its
 * read failed before confirming any, for the account it was added for, which gh confirms as signed
 * in now: its name is then the user's own choice, shown with why it couldn't be read so it can be
 * removed. A read that confirmed another account says nothing of whose repository it is. Workspace
 * repositories stay as read, saying they are added too while they are, whatever field they name.
 */
export function addedChecked(board: TaskBoard, current: readonly AddedTaskSource[]): TaskBoard {
  const added = new Map(
    current.map((each) => [addedKey(repositoryId(each.source), each.viewer), each] as const)
  )
  return {
    ...board,
    repositories: board.repositories.flatMap((repository) => {
      const account =
        repository.viewer ??
        (repository.status === 'problem' ? (repository.added?.account ?? null) : null)
      const now = account === null ? undefined : added.get(addedKey(repository.id, account))
      // Named as added only for the account checked now: never the one the read began with.
      const still = now === undefined ? null : { origin: now.origin, account: now.viewer }
      if (repository.projects.length > 0) return [{ ...repository, added: still }]
      return still === null || now?.source.field !== repository.field
        ? []
        : [{ ...repository, added: still }]
    })
  }
}

/** How many repositories are read at once: each read runs `gh` twice. */
const REPOSITORY_READS = 4

/** The repositories the folders' settings and the added projects name, read locally. */
type Named = { configured: Configured[]; unconfigured: UnconfiguredProject[] }

async function configuredSources(
  folders: readonly string[],
  added: readonly AddedTaskSource[],
  home?: string
): Promise<Named> {
  const repositories = new Map<string, Configured>()
  const unconfigured: UnconfiguredProject[] = []
  for (const folder of folders) {
    const project = basename(folder)
    let source: TaskWorkflowSource | null
    try {
      source = await taskWorkflowSource(folder, home)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      unconfigured.push({ name: project, problem: reason })
      continue
    }
    if (source === null) {
      unconfigured.push({ name: project, problem: null })
      continue
    }
    const key = repositoryId(source).toLowerCase()
    const known = repositories.get(key)
    if (known === undefined)
      repositories.set(key, {
        source,
        root: folder,
        projects: [project],
        added: null,
        viewer: null
      })
    else if (!known.projects.includes(project)) known.projects.push(project)
  }
  for (const { source, viewer, origin } of added) {
    const key = repositoryId(source).toLowerCase()
    const known = repositories.get(key)
    // A workspace project's repository is read as the workspace reads it.
    if (known === undefined)
      repositories.set(key, {
        source,
        root: home ?? homedir(),
        projects: [],
        added: { origin, account: viewer },
        viewer
      })
    else known.added ??= { origin, account: viewer }
  }
  return { configured: [...repositories.values()], unconfigured }
}

/**
 * The tasks of the repositories the folders' task workflow settings name, and of those added to
 * Tasks, read-only through the user's `gh`. Folders naming the same repository (a linked worktree
 * and its repository) share it; an added one the workspace names is read with the workspace's
 * settings.
 */
export async function readTaskBoard(
  folders: readonly string[],
  added: readonly AddedTaskSource[] = [],
  request: TaskBoardRequest = { done: false, reread: 'none' },
  home?: string
): Promise<{ board: TaskBoard; confirmations: Map<string, ListConfirmation> }> {
  return readNamed(await configuredSources(folders, added, home), request)
}

async function readNamed(
  { configured, unconfigured }: Named,
  request: TaskBoardRequest
): Promise<{ board: TaskBoard; confirmations: Map<string, ListConfirmation> }> {
  const names = configured.map(({ source }) => source.repo.toLowerCase())
  const read = await mapWithConcurrency(configured, REPOSITORY_READS, (each) => {
    const name =
      names.filter((repo) => repo === each.source.repo.toLowerCase()).length > 1
        ? `${each.source.owner}/${each.source.repo}`
        : each.source.repo
    // An unexpected failure's message could quote anything: it is said in the app's words.
    return readRepository(each, name, request).catch(() => {
      cache.drop(repositoryId(each.source))
      return {
        repository: {
          id: repositoryId(each.source),
          name,
          url: repositoryUrl(each.source),
          field: each.source.field,
          projects: each.projects,
          added: each.added,
          status: 'problem',
          problem: 'failed',
          message: 'The tasks couldn’t be read.',
          viewer: null,
          confirmation: null
        } satisfies TaskRepository,
        confirmation: null
      }
    })
  })
  const confirmations = new Map<string, ListConfirmation>()
  for (const { repository, confirmation } of read)
    if (confirmation !== null) confirmations.set(repository.id.toLowerCase(), confirmation)
  return {
    board: {
      repositories: read.map((each) => each.repository),
      unconfigured,
      projectsProblem: null,
      readAt: new Date().toISOString()
    },
    confirmations
  }
}

/** A repository the board last showed listed: what it was confirmed under and the tasks it listed. */
type Listed = {
  confirmation: ListConfirmation
  token: string
  tasks: Set<string>
  name: string
  projects: readonly string[]
  /** Set when kept across a passing failure rather than confirmed on the latest read. */
  stale?: true
  /** Set when the latest board read reused lists past TASK_LIST_FRESH_MS. */
  expired?: true
}

const listedTask = (number: number, stage: WorkflowStage, updatedAt: string): string =>
  `${number} ${stage} ${updatedAt}`

/** The repositories whose tasks' details may be read, as the latest board read listed them. */
const confirmed = new Map<string, Listed>()

/**
 * Sets what task details may be read for: the tasks of the repositories the board shows listed,
 * under the confirmation they were read with. One whose read failed in passing under the very same
 * confirmation keeps what it had, as the board keeps showing those tasks.
 */
export function rememberConfirmed(
  board: TaskBoard,
  confirmations: ReadonlyMap<string, ListConfirmation>
): void {
  const earlier = new Map(confirmed)
  confirmed.clear()
  for (const repository of board.repositories) {
    const key = repository.id.toLowerCase()
    if (repository.status === 'listed') {
      const confirmation = confirmations.get(key)
      if (
        confirmation === undefined ||
        confirmationToken(confirmation) !== repository.confirmation ||
        confirmation.viewer !== repository.viewer
      )
        continue
      const tasks = new Set(
        Object.values(repository.stages).flatMap(({ tasks: listed }) =>
          listed.map((task) => listedTask(task.number, task.stage, task.updatedAt))
        )
      )
      confirmed.set(key, {
        confirmation,
        token: repository.confirmation,
        tasks,
        name: repository.name,
        projects: repository.projects,
        ...(repository.expired ? { expired: true as const } : {})
      })
    } else if (repository.problem === 'unavailable' && repository.confirmation !== null) {
      const before = earlier.get(key)
      if (before?.token === repository.confirmation) confirmed.set(key, { ...before, stale: true })
    }
  }
}

/** The repositories the latest board read showed listed, as confirmed: History reads only these. */
export const confirmedListings = (): ReadonlyMap<string, Readonly<Listed>> => confirmed

/**
 * The open workspace's folders and the projects added for gh's signed-in accounts, at one moment;
 * why the added ones couldn't be read, when they couldn't.
 */
export type SourcesNow = {
  folders: readonly string[]
  added: readonly AddedTaskSource[]
  addedProblem: string | null
  /** `host login` of each account gh confirms signed in; null when gh couldn't say. */
  accounts: readonly string[] | null
}

/** Where the board reads from now, asked anew each time. */
export type TaskSources = () => Promise<SourcesNow>

/**
 * Whether a confirmation's source is still one the board reads, by the sources at one moment: the
 * project added for its account, or its folder and that folder's settings as they are now.
 */
export async function stillEligible(
  confirmation: ListConfirmation,
  { folders, added }: Pick<SourcesNow, 'folders' | 'added'>,
  home?: string
): Promise<boolean> {
  const { source } = confirmation
  const same = (other: TaskWorkflowSource): boolean =>
    other.host === source.host &&
    other.owner.toLowerCase() === source.owner.toLowerCase() &&
    other.repo.toLowerCase() === source.repo.toLowerCase() &&
    other.field === source.field
  if (confirmation.addedViewer !== null)
    return added.some((each) => each.viewer === confirmation.addedViewer && same(each.source))
  if (!folders.includes(confirmation.root)) return false
  try {
    const now = await taskWorkflowSource(confirmation.root, home)
    return now !== null && same(now)
  } catch {
    return false
  }
}

/**
 * The board with only the repositories the sources at one moment still name: added ones as
 * {@link addedChecked} keeps them, and each confirmed repository's added project, or folder and
 * settings as they are now. One no longer named goes whole, its lists and confirmation with it.
 */
export async function stillNamed(
  board: TaskBoard,
  confirmations: Map<string, ListConfirmation>,
  now: Pick<SourcesNow, 'folders' | 'added'>,
  home?: string
): Promise<TaskBoard> {
  const checked = addedChecked(board, now.added)
  const kept = await Promise.all(
    checked.repositories.map(async (repository) => {
      const confirmation = confirmations.get(repository.id.toLowerCase())
      return confirmation === undefined || (await stillEligible(confirmation, now, home))
    })
  )
  const repositories = checked.repositories.filter((_repository, index) => kept[index] === true)
  const named = new Set(repositories.map((repository) => repository.id.toLowerCase()))
  for (const repository of board.repositories)
    if (!named.has(repository.id.toLowerCase())) {
      cache.drop(repository.id)
      confirmations.delete(repository.id.toLowerCase())
    }
  return { ...checked, repositories }
}

let boardsBegun = 0
let boardRemembered = 0

/** What a board is read from, at one moment: the repositories named, how, and the accounts. */
const readFrom = (named: Named, now: SourcesNow): string | null =>
  now.accounts === null ? null : JSON.stringify([named, now.addedProblem, now.accounts])

/** The host a repository's `id` names: `owner/repo` leaves out github.com. */
const hostOf = (id: string): string => {
  const [host, ...rest] = id.split('/')
  return rest.length === 2 && host !== undefined ? host : 'github.com'
}

/**
 * When a board read at `now` may be shown again from: its oldest list's read; null when it shows
 * lists expired, read again at once, or one read as an account gh doesn't confirm signed in (a
 * folder's own `gh`), whose change the next opening couldn't tell.
 */
export function reusableFrom(
  board: TaskBoard,
  accounts: readonly string[],
  now: number
): number | null {
  const listed = board.repositories.flatMap((each) => (each.status === 'listed' ? [each] : []))
  if (
    listed.some((each) => each.expired || !accounts.includes(`${hostOf(each.id)} ${each.viewer}`))
  )
    return null
  return Math.min(now, ...listed.map((each) => Date.parse(each.listedAt)))
}

/**
 * The board as {@link readTaskBoard} reads it from the sources as they are, then checked against
 * them as they are once it was read: a repository no longer named (a project removed, its folder left or
 * its settings changed meanwhile) goes, name, tasks and all, with its lists. Only the latest board
 * read begun sets what details may be read for and which repositories' lists are kept.
 */
export async function readCheckedTaskBoard(
  sources: TaskSources,
  request: TaskBoardRequest,
  home?: string
): Promise<TaskBoard> {
  const begun = ++boardsBegun
  const first = await sources()
  const named = await configuredSources(first.folders, first.added, home)
  const readOf = readFrom(named, first)
  const kept = latest
  // Reopened within TASK_LIST_FRESH_MS, the board is shown again without asking GitHub.
  if (
    request.reread === 'none' &&
    kept !== null &&
    kept.from === readOf &&
    fresh(kept.at, Date.now()) &&
    (kept.done || !request.done)
  ) {
    featureBoundary()
    return kept.board
  }
  const { board, confirmations } = await readNamed(named, request)
  // One moment's sources for the whole board; each folder's settings are read again.
  const now = await sources()
  const checked = {
    ...(await stillNamed(board, confirmations, now, home)),
    projectsProblem: now.addedProblem
  }
  const from = readFrom(await configuredSources(now.folders, now.added, home), now)
  // Turned off meanwhile, Tasks keeps nothing of it.
  featureBoundary()
  const { repositories } = checked
  if (begun > boardRemembered) {
    boardRemembered = begun
    cache.keepRepositories(repositories.map((repository) => repository.id))
    rememberConfirmed(checked, confirmations)
    // Only a board read from the sources as they still are is reused.
    const at =
      from !== null && from === readOf && now.accounts !== null
        ? reusableFrom(checked, now.accounts, Date.now())
        : null
    latest = at === null || from === null ? null : { board: checked, from, done: request.done, at }
  }
  return checked
}

/** Tasks turned off: every list and confirmation goes, and no board read under way keeps its own. */
export function forgetTaskBoard(): void {
  cache.clear()
  confirmed.clear()
  latest = null
  boardRemembered = boardsBegun
}

const REFRESH_FIRST = 'Refresh the board, then open the task again.'

/**
 * TASK_DETAILS_QUERY's answer, for the task as the board lists it: the account, repository,
 * number, stage (as the issue's own field value says, exactly) and version must all be the ones it
 * was listed with.
 */
export function parseTaskDetails(
  json: string,
  confirmation: ListConfirmation,
  expected: { number: number; stage: WorkflowStage; updatedAt: string }
): TaskDetailsResult {
  const unknown = {
    status: 'failed',
    message: 'GitHub answered in a form this app does not know.'
  } as const
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return unknown
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const repository = isPlainObject(data) ? data['repository'] : null
  if (!isPlainObject(viewer) || !isPlainObject(repository)) return unknown
  if (viewer['login'] !== confirmation.viewer)
    return { status: 'unavailable', message: `The signed-in gh account changed. ${REFRESH_FIRST}` }
  const { owner, repo } = confirmation.source
  if (
    !text(repository['nameWithOwner']) ||
    repository['nameWithOwner'].toLowerCase() !== `${owner}/${repo}`.toLowerCase()
  )
    return { status: 'unavailable', message: `${owner}/${repo} answers under another name.` }
  const issue = repository['issue']
  if (!isPlainObject(issue) || issue['number'] !== expected.number)
    return { status: 'unavailable', message: 'The issue can’t be read any more.' }
  const { body, updatedAt } = issue
  if (!text(body) || !text(updatedAt)) return unknown
  if (
    updatedAt !== expected.updatedAt ||
    workflowStageOf(issue['issueFieldValues'], confirmation.field) !== expected.stage
  )
    return {
      status: 'unavailable',
      message: `The issue changed since it was listed. ${REFRESH_FIRST}`
    }
  const clean = credentialFreeText(body)
  // Markdown reduced to text can join what the body kept apart: the excerpt is checked again.
  return { status: 'read', body: clean, excerpt: credentialFreeText(taskExcerpt(clean)) }
}

const ISSUE_NUMBER_LIMIT = 2 ** 31 - 1

/** The request as main checks it: anything else is refused before GitHub is asked. */
function detailsRequest(request: unknown): TaskDetailsRequest | null {
  if (!isPlainObject(request)) return null
  const { repository, number, confirmation, viewer, field, stage, updatedAt } = request
  if (!text(repository) || !text(confirmation) || !text(viewer)) return null
  if (!text(field) || !text(updatedAt)) return null
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) return null
  if (number < 1 || number > ISSUE_NUMBER_LIMIT) return null
  const known = WORKFLOW_STAGES.find((each) => each === stage)
  if (known === undefined) return null
  return { repository, number, confirmation, viewer, field, stage: known, updatedAt }
}

/**
 * The latest board read's record of the task asked for: the same repository, confirmation,
 * account and field, and the task listed in that stage at that version. Null for anything else.
 */
function listedFor(asked: TaskDetailsRequest): Listed | null {
  const entry = confirmed.get(asked.repository.toLowerCase())
  if (entry === undefined) return null
  const { confirmation } = entry
  return entry.token === asked.confirmation &&
    repositoryId(confirmation.source) === asked.repository &&
    confirmation.viewer === asked.viewer &&
    confirmation.source.field === asked.field &&
    entry.tasks.has(listedTask(asked.number, asked.stage, asked.updatedAt))
    ? entry
    : null
}

/**
 * A listed task's issue body, read-only, under `confirmation`, while `holds` (its listing) and the
 * confirmation's folder or added project hold, both when it is asked and once GitHub has answered. Every
 * failure is said in the app's words.
 */
export async function readListedBody(
  task: { number: number; stage: WorkflowStage; updatedAt: string },
  confirmation: ListConfirmation,
  holds: () => boolean,
  sources: TaskSources,
  home?: string
): Promise<TaskDetailsResult> {
  const unavailable = { status: 'unavailable', message: REFRESH_FIRST } as const
  if (!holds() || !(await stillEligible(confirmation, await sources(), home))) return unavailable
  // A board read may have finished while eligibility was checked.
  if (!holds()) return unavailable
  const { source, root } = confirmation
  const gh = await findGh(root)
  if (gh === null)
    return { status: 'failed', message: 'gh, the GitHub CLI, is not on your shell’s PATH.' }
  const run = await runGh(gh, root, [
    'api',
    'graphql',
    '--hostname',
    source.host,
    '-f',
    `owner=${source.owner}`,
    '-f',
    `name=${source.repo}`,
    '-F',
    `number=${task.number}`,
    '-f',
    `query=${TASK_DETAILS_QUERY}`
  ])
  if (run.exitCode !== 0) return { status: 'failed', message: ghProblem(run, source.host).message }
  const details = parseTaskDetails(run.stdout, confirmation, task)
  // A board read, a folder or added project gone or settings changed meanwhile: the answer is no longer the card's.
  if (!holds()) return unavailable
  if (!(await stillEligible(confirmation, await sources(), home))) return unavailable
  return holds() ? details : unavailable
}

export const TASK_NOT_LISTED =
  'The task is no longer listed for this account. Refresh the board and try again.'

/**
 * Validates a task launch request against the latest fresh board listing, the currently confirmed
 * gh account, and eligible sources, returning its verified repository id, fixed stage prompt, and
 * a synchronous listing check. Refuses invalid, History-only, stale, expired, unconfirmed-account
 * or ineligible tasks.
 */
export async function checkedTaskLaunch(
  request: unknown,
  sources: SourcesNow | TaskSources,
  home?: string
): Promise<{ repository: string; prompt: string; holds: () => boolean }> {
  const asked = detailsRequest(request)
  if (asked === null) throw new Error('Invalid task request.')
  const listed = listedFor(asked)
  if (listed === null || listed.stale || listed.expired) throw new Error(TASK_NOT_LISTED)
  const holds = (): boolean => {
    const current = listedFor(asked)
    return current?.token === listed.token && !current.stale && !current.expired
  }
  const now = typeof sources === 'function' ? await sources() : sources
  const { source, viewer } = listed.confirmation
  if (
    now.accounts === null ||
    !now.accounts.includes(`${source.host} ${viewer}`) ||
    !(await stillEligible(listed.confirmation, now, home)) ||
    !holds()
  )
    throw new Error(TASK_NOT_LISTED)
  return {
    repository: repositoryId(source),
    prompt: taskLaunchPrompt(issueUrl(source, asked.number), asked.stage),
    holds
  }
}

/**
 * One listed task's issue body, read-only: only a task the latest board read listed, under the
 * confirmation it was listed with, while its folder or added project still names it, both when it is asked
 * and when GitHub has answered. Every failure is said in the app's words.
 */
export async function readTaskDetails(
  request: unknown,
  sources: TaskSources,
  home?: string
): Promise<TaskDetailsResult> {
  const asked = detailsRequest(request)
  if (asked === null) throw new Error('Invalid task request.')
  const listed = listedFor(asked)
  if (listed === null) return { status: 'unavailable', message: REFRESH_FIRST }
  return readListedBody(
    asked,
    listed.confirmation,
    () => listedFor(asked)?.token === listed.token,
    sources,
    home
  )
}
