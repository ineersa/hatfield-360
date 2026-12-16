import { homedir } from 'node:os'
import { basename } from 'node:path'
import { mapWithConcurrency } from '../../shared/limited-concurrency'
import { isPlainObject } from '../../shared/plain-object'
import {
  type StageTasks,
  type Task,
  TASK_STAGE_LIMIT,
  type TaskBoard,
  type TaskPullRequest,
  type TaskRepository,
  type UnconfiguredProject,
  WORKFLOW_STAGES,
  type WorkflowStage
} from '../../shared/task-board-api'
import { findGh, runGh } from '../git/review'
import { githubText } from '../github/github-text'
import {
  ghProblem,
  otherOptions,
  resolveWorkflowField,
  type TaskWorkflowSource,
  taskWorkflowSource,
  type WorkflowField,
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

/** Every stage's most recently updated issues in one request: closed ones too, as a closed issue can still be in review. */
const TASKS_QUERY = `query($owner:String!,$name:String!,$field:ID!,$first:Int!){viewer{login}repository(owner:$owner,name:$name){${WORKFLOW_STAGES.map(stageSelection).join('')}}}fragment stage on IssueConnection{totalCount nodes{number title body state updatedAt author{login}assignees(first:10){nodes{login}}issueFieldValues(first:50){pageInfo{hasNextPage}nodes{...on IssueFieldSingleSelectValue{name optionId field{...on IssueFieldSingleSelect{id}}}}}closedByPullRequestsReferences(first:5,includeClosedPrs:true){nodes{number url state}}linkedBranches(first:5){nodes{ref{name}}}}}`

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
  return page.test(url) ? { number, url, state } : null
}

/** A repository's https address, for issue links built here rather than taken from an answer. */
const repositoryUrl = (source: TaskWorkflowSource): string =>
  `https://${source.host}/${source.owner}/${source.repo}`

function taskOf(
  node: unknown,
  stage: WorkflowStage,
  field: WorkflowField,
  source: TaskWorkflowSource
): Task | null {
  if (!isPlainObject(node)) return null
  const { number, title, body, state, updatedAt, author } = node
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return null
  if (!text(title) || !text(body) || !text(updatedAt) || Number.isNaN(Date.parse(updatedAt)))
    return null
  // The filter chose it by this stage; an issue moved meanwhile is left for the next read. With
  // more field values than were read, the value may be among the rest: the filter's word stands.
  const values = node['issueFieldValues']
  const read = workflowStageOf(values, field)
  const more =
    isPlainObject(values) &&
    isPlainObject(values['pageInfo']) &&
    values['pageInfo']['hasNextPage'] === true
  if (read !== stage && !(read === null && more)) return null
  const clean = githubText(body)
  return {
    number,
    title: githubText(title),
    body: clean,
    excerpt: taskExcerpt(clean),
    url: `${repositoryUrl(source)}/issues/${number}`,
    closed: state === 'CLOSED',
    updatedAt,
    stage,
    author: isPlainObject(author) && text(author['login']) ? githubText(author['login']) : null,
    assignees: logins(node['assignees']).map(githubText),
    pullRequests: nodesOf(node['closedByPullRequestsReferences']).flatMap((each) => {
      const pullRequest = pullRequestOf(each, source.host)
      return pullRequest === null ? [] : [pullRequest]
    }),
    branches: nodesOf(node['linkedBranches']).flatMap((each) =>
      isPlainObject(each) && isPlainObject(each['ref']) && text(each['ref']['name'])
        ? [githubText(each['ref']['name'])]
        : []
    )
  }
}

/** TASKS_QUERY's answer: the account that read it and each stage's tasks; null when it isn't one. */
export function parseTasks(
  json: string,
  field: WorkflowField,
  source: TaskWorkflowSource
): { viewer: string; stages: Record<WorkflowStage, StageTasks> } | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const repository = isPlainObject(data) ? data['repository'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(repository) || !isPlainObject(viewer) || !text(viewer['login'])) return null
  const stages: Partial<Record<WorkflowStage, StageTasks>> = {}
  for (const stage of WORKFLOW_STAGES) {
    const connection = repository[STAGE_ALIASES[stage]]
    if (!isPlainObject(connection) || typeof connection['totalCount'] !== 'number') return null
    if (!Array.isArray(connection['nodes'])) return null
    const tasks = connection['nodes'].flatMap((node) => {
      const task = taskOf(node, stage, field, source)
      return task === null ? [] : [task]
    })
    stages[stage] = {
      tasks,
      total: Math.max(connection['totalCount'], connection['nodes'].length),
      dropped: connection['nodes'].length - tasks.length
    }
  }
  const { TODO, DONE } = stages
  const inProgress = stages['IN-PROGRESS']
  const codeReview = stages['CODE-REVIEW']
  if (!TODO || !inProgress || !codeReview || !DONE) return null
  return {
    viewer: viewer['login'],
    stages: { TODO, 'IN-PROGRESS': inProgress, 'CODE-REVIEW': codeReview, DONE }
  }
}

/** A task repository's identity: `owner/repo`, with its host first when it isn't github.com. */
export const repositoryId = (source: TaskWorkflowSource): string =>
  `${source.host === 'github.com' ? '' : `${source.host}/`}${source.owner}/${source.repo}`

/** A repository pinned in the GitHub view with its workflow field, for the account (`viewer`) that pinned it. */
export type PinnedTaskSource = { source: TaskWorkflowSource; viewer: string }

type Configured = {
  source: TaskWorkflowSource
  root: string
  projects: string[]
  pinned: boolean
  /** The only account its tasks may be read as: a pinned-only repository's. */
  viewer: string | null
}

async function readRepository(configured: Configured, name: string): Promise<TaskRepository> {
  const { source, root, projects, pinned } = configured
  const base = {
    id: repositoryId(source),
    name,
    url: repositoryUrl(source),
    field: source.field,
    projects,
    pinned
  }
  const gh = await findGh(root)
  if (gh === null)
    return {
      ...base,
      status: 'problem',
      problem: 'no-gh',
      message: 'gh, the GitHub CLI, is not on your shell’s PATH.',
      viewer: null
    }
  const resolved = await resolveWorkflowField(gh, root, source)
  if ('problem' in resolved) return { ...base, status: 'problem', ...resolved, viewer: null }
  const { viewer } = resolved
  if (configured.viewer !== null && viewer !== configured.viewer)
    return {
      ...base,
      status: 'problem',
      problem: 'account-changed',
      message: 'It was pinned for another gh account than the one signed in now.',
      viewer: null
    }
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
    `field=${resolved.field.id}`,
    '-F',
    `first=${TASK_STAGE_LIMIT}`,
    '-f',
    `query=${TASKS_QUERY}`
  ])
  if (run.exitCode !== 0)
    return { ...base, status: 'problem', ...ghProblem(run, source.host), viewer }
  const tasks = parseTasks(run.stdout, resolved.field, source)
  if (tasks === null)
    return {
      ...base,
      status: 'problem',
      problem: 'failed',
      message: 'GitHub answered in a form this app does not know.',
      viewer
    }
  // The tasks are the account's that read them: a switch between the two reads isn't mixed in.
  if (tasks.viewer !== viewer)
    return {
      ...base,
      status: 'problem',
      problem: 'account-changed',
      message: 'The signed-in gh account changed while the tasks were read.',
      viewer: null
    }
  return {
    ...base,
    status: 'listed',
    viewer,
    stages: tasks.stages,
    otherOptions: otherOptions(resolved.field).map(githubText)
  }
}

/** A pin's identity on the board: the repository, its field and the account it was pinned for. */
const pinKey = (id: string, field: string, viewer: string): string =>
  `${id.toLowerCase()} ${field} ${viewer}`

/**
 * The board with only what the pins still current (`current`, gh's signed-in accounts asked again
 * once the board was read) let it show: a repository read only for a pin is dropped, name and all,
 * unless the account that pinned it still does and the read confirmed that account. An unconfirmed
 * read (another account, a switch midway, a failure before the account was known) says nothing of
 * whose repository it is. Workspace repositories stay as read.
 */
export function pinnedChecked(board: TaskBoard, current: readonly PinnedTaskSource[]): TaskBoard {
  const pins = new Set(
    current.map(({ source, viewer }) => pinKey(repositoryId(source), source.field, viewer))
  )
  const confirmed = (repository: TaskRepository): boolean =>
    repository.viewer !== null &&
    pins.has(pinKey(repository.id, repository.field, repository.viewer))
  return {
    ...board,
    repositories: board.repositories.flatMap((repository) =>
      repository.projects.length === 0
        ? confirmed(repository)
          ? [repository]
          : []
        : [{ ...repository, pinned: repository.pinned && confirmed(repository) }]
    )
  }
}

/** How many repositories are read at once: each read runs `gh` twice. */
const REPOSITORY_READS = 4

/**
 * The tasks of the repositories the folders' task workflow settings name, and of those pinned with
 * a workflow field, read-only through the user's `gh`. Folders naming the same repository (a linked
 * worktree and its repository) share it; a pinned one the workspace names is read with the
 * workspace's settings.
 */
export async function readTaskBoard(
  folders: readonly string[],
  pins: readonly PinnedTaskSource[] = [],
  home?: string
): Promise<TaskBoard> {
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
        pinned: false,
        viewer: null
      })
    else if (!known.projects.includes(project)) known.projects.push(project)
  }
  for (const { source, viewer } of pins) {
    const key = repositoryId(source).toLowerCase()
    const known = repositories.get(key)
    // A workspace project's repository is read as the workspace reads it.
    if (known === undefined)
      repositories.set(key, { source, root: home ?? homedir(), projects: [], pinned: true, viewer })
    else known.pinned = true
  }
  const configured = [...repositories.values()]
  const names = configured.map(({ source }) => source.repo.toLowerCase())
  const read = await mapWithConcurrency(configured, REPOSITORY_READS, (each) => {
    const name =
      names.filter((repo) => repo === each.source.repo.toLowerCase()).length > 1
        ? `${each.source.owner}/${each.source.repo}`
        : each.source.repo
    // An unexpected failure's message could quote anything: it is said in the app's words.
    return readRepository(each, name).catch((): TaskRepository => ({
      id: repositoryId(each.source),
      name,
      url: repositoryUrl(each.source),
      field: each.source.field,
      projects: each.projects,
      pinned: each.pinned,
      status: 'problem',
      problem: 'failed',
      message: 'The tasks couldn’t be read.',
      viewer: null
    }))
  })
  return { repositories: read, unconfigured, readAt: new Date().toISOString() }
}
