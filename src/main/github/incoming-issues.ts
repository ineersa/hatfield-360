import type {
  GitHubAccount,
  IssueDetails,
  IssueItem,
  OwnedRepository,
  WorkflowEvidence
} from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { taskExcerpt } from '../tasks/task-board'
import {
  ISSUE_FIELD_NODE,
  issueFieldsOf,
  type WorkflowField,
  workflowField,
  workflowStageOf
} from '../tasks/task-workflow'
import { githubText, REPOSITORY_NAME, safeNodeId, safeRepository } from './github-text'
import {
  actorOf,
  AUTHOR,
  COMMENT,
  connection,
  kept,
  knownLogin,
  redactedText,
  responsesOf,
  type Shape
} from './pull-request-attention'

/** Owned repositories per page, and pages read: past these, discovery says how many it left out. */
export const OWNED_MAX_PAGES = 2

/**
 * The account's own repositories, most recently updated first, with what decides whether their
 * issues are read: forks and archived ones are listed too.
 */
export const OWNED_QUERY = `query($after:String){viewer{login repositories(first:100,after:$after,ownerAffiliations:[OWNER],orderBy:{field:UPDATED_AT,direction:DESC}){totalCount pageInfo{hasNextPage endCursor}nodes{id nameWithOwner isFork isArchived hasIssuesEnabled issues(states:OPEN){totalCount}}}}}`

const text = (value: unknown): value is string => typeof value === 'string'
/** An answer's viewer: one shaped like a credential makes it no answer at all. */
const login = (value: unknown): value is string => text(value) && knownLogin(value)
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function parse(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/**
 * One page of {@link OWNED_QUERY}'s answer, only the fields asked for; null when it isn't one.
 * A repository whose name is shaped like a credential is left out, and not counted in `total`.
 */
export function ownedPage(json: string): {
  viewer: string
  total: number
  next: string | null
  repositories: OwnedRepository[]
} | null {
  const value = parse(json)
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const list = isPlainObject(viewer) ? viewer['repositories'] : null
  if (!isPlainObject(viewer) || !login(viewer['login']) || !isPlainObject(list)) return null
  const { totalCount, pageInfo, nodes } = list
  if (!count(totalCount) || !isPlainObject(pageInfo) || !Array.isArray(nodes)) return null
  const repositories: OwnedRepository[] = []
  let refused = 0
  for (const node of nodes) {
    if (!isPlainObject(node)) return null
    const { id, nameWithOwner, isFork, isArchived, hasIssuesEnabled, issues } = node
    const open = isPlainObject(issues) ? issues['totalCount'] : null
    if (
      text(nameWithOwner) &&
      REPOSITORY_NAME.test(nameWithOwner) &&
      !safeRepository(nameWithOwner)
    ) {
      refused++
      continue
    }
    if (
      !safeRepository(nameWithOwner) ||
      typeof isFork !== 'boolean' ||
      typeof isArchived !== 'boolean' ||
      typeof hasIssuesEnabled !== 'boolean' ||
      !count(open)
    )
      return null
    repositories.push({
      repository: nameWithOwner,
      id: safeNodeId(id) ? id : null,
      fork: isFork,
      archived: isArchived,
      issuesEnabled: hasIssuesEnabled,
      openIssues: open
    })
  }
  const cursor = pageInfo['endCursor']
  const next = pageInfo['hasNextPage'] === true && text(cursor) ? cursor : null
  return { viewer: viewer['login'], total: totalCount - refused, next, repositories }
}

/** Repositories read per request: one `gh` call for each batch, never one per repository. */
export const ISSUE_BATCH = 10

/** The newest open issues read per repository. */
const ISSUES_READ = 20

/** Issues opened this long before a repository's first read are its baseline: shown, not new. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000

/** Up to {@link ISSUE_BATCH} repositories' fields and newest open issues: `$o<i>`, `$n<i>` name repository i. */
export function issuesQuery(repositories: number): string {
  const indexes = Array.from({ length: repositories }, (_unused, index) => index)
  const variables = indexes.map((index) => `$o${index}:String!,$n${index}:String!`).join(',')
  const aliases = indexes
    .map((index) => `r${index}:repository(owner:$o${index},name:$n${index}){...incoming}`)
    .join('')
  return `query(${variables}){viewer{login}${aliases}}fragment incoming on Repository{id nameWithOwner isArchived hasIssuesEnabled ${REPOSITORY_FIELDS} issues(states:OPEN,first:${ISSUES_READ},orderBy:{field:CREATED_AT,direction:DESC}){totalCount nodes{id number title body createdAt author{__typename login}issueFieldValues(first:20){${ISSUE_VALUES}}comments(last:3){totalCount nodes{author{__typename login}createdAt}}}}}`
}

const FIELDS: Shape = {
  pageInfo: { hasNextPage: 'value' },
  nodes: {
    __typename: 'value',
    id: 'value',
    name: 'text',
    options: { id: 'value', name: 'text' }
  }
}

/** An issue's single-select field values, as {@link membership} reads them. */
const FIELD_VALUES: Shape = {
  pageInfo: { hasNextPage: 'value' },
  nodes: { name: 'text', optionId: 'value', field: { id: 'value' } }
}

/** What an issue's field values are read with: `issueFieldValues{${ISSUE_VALUES}}`. */
export const ISSUE_VALUES = `pageInfo{hasNextPage}nodes{...on IssueFieldSingleSelectValue{name optionId field{...on IssueFieldSingleSelect{id}}}}`

/** What a repository's fields are read with, to tell its tasks apart. */
export const REPOSITORY_FIELDS = `viewerCanSeeIssueFields issueFields(first:100){pageInfo{hasNextPage}nodes{${ISSUE_FIELD_NODE}}}`

const issueShape = (content: 'body' | 'excerpt'): Shape => ({
  id: 'value',
  number: 'value',
  title: 'text',
  [content]: 'text',
  createdAt: 'value',
  author: AUTHOR,
  issueFieldValues: FIELD_VALUES,
  comments: { totalCount: 'value', nodes: { author: AUTHOR, createdAt: 'value' } }
})

/** A repository of {@link issuesQuery}'s answer as kept: its issues' bodies cut to an excerpt. */
const STORED_ISSUE = issueShape('excerpt')
const STORED_REPOSITORY: Shape = {
  id: 'value',
  nameWithOwner: 'value',
  isArchived: 'value',
  hasIssuesEnabled: 'value',
  viewerCanSeeIssueFields: 'value',
  issueFields: FIELDS,
  issues: { totalCount: 'value', nodes: STORED_ISSUE }
}
const ANSWERED_REPOSITORY: Shape = {
  ...STORED_REPOSITORY,
  issues: { totalCount: 'value', nodes: issueShape('body') }
}

/** An answered issue node as kept: the body gives way to its excerpt. */
function storedIssue(node: unknown): unknown {
  if (!isPlainObject(node)) return node
  const { body, ...rest } = node
  return kept({ ...rest, excerpt: text(body) ? taskExcerpt(body) : null }, STORED_ISSUE)
}

/**
 * {@link issuesQuery}'s answer: the account that read it and each repository as kept, in the order
 * asked, null for one it couldn't read. Null when it isn't an answer to the query: then GitHub
 * refused the whole request.
 */
export function issuesAnswer(
  json: string,
  repositories: number
): { viewer: string; repositories: (Record<string, unknown> | null)[] } | null {
  const value = parse(json)
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  if (!isPlainObject(data) || !isPlainObject(viewer) || !login(viewer['login'])) return null
  const read: (Record<string, unknown> | null)[] = []
  for (let index = 0; index < repositories; index++) {
    const answered = data[`r${index}`]
    const repository = isPlainObject(answered) ? kept(answered, ANSWERED_REPOSITORY) : null
    if (!isPlainObject(repository)) {
      read.push(null)
      continue
    }
    const issues = repository['issues']
    const nodes = isPlainObject(issues) ? issues['nodes'] : null
    read.push(
      isPlainObject(issues) && Array.isArray(nodes)
        ? { ...repository, issues: { ...issues, nodes: nodes.map(storedIssue) } }
        : repository
    )
  }
  return { viewer: viewer['login'], repositories: read }
}

/** A kept repository read back from the cache, cut to the stored fields again. */
export const storedRepository = (value: unknown): Record<string, unknown> | null => {
  const repository = kept(value, STORED_REPOSITORY)
  return isPlainObject(repository) ? repository : null
}

/** A confirmed answer of no open issues, for a repository discovery counted none in. */
export const NO_ISSUES: Record<string, unknown> = { issues: { totalCount: 0, nodes: [] } }

type IncomingRead = {
  items: IssueItem[]
  /** Null for a repository confirmed to have no open issues: nothing needed telling apart. */
  evidence: WorkflowEvidence | null
  /** Open issues in the window may be past those read. */
  partial: boolean
}

type Evidence = {
  /** Every field named for the repository, resolved: a value in one makes an issue a task. */
  named: WorkflowField[]
  /** Other fields that hold the workflow's stages: a value in one makes an issue uncertain. */
  unmapped: WorkflowField[]
  summary: WorkflowEvidence
}

const uncertain = (message: string): Evidence => ({
  named: [],
  unmapped: [],
  summary: { kind: 'uncertain', message }
})

/**
 * How the repository's tasks are told apart, from its fields and the names given for it. Fields it
 * couldn't see, read in full, or read in a form this app knows say nothing: all its issues may be
 * tasks.
 */
function evidenceOf(
  repository: Record<string, unknown>,
  names: readonly string[],
  namesProblem: string | null
): Evidence {
  if (namesProblem !== null) return uncertain(namesProblem)
  const visible = repository['viewerCanSeeIssueFields']
  if (visible === false)
    return uncertain('The signed-in account can’t see this repository’s issue fields.')
  const read = repository['issueFields']
  const nodes = isPlainObject(read) ? read['nodes'] : null
  const pageInfo = isPlainObject(read) ? read['pageInfo'] : null
  const more = isPlainObject(pageInfo) ? pageInfo['hasNextPage'] : null
  const fields = Array.isArray(nodes) ? issueFieldsOf(nodes) : null
  if (visible !== true || fields === null || typeof more !== 'boolean')
    return uncertain('Its issue fields couldn’t be read.')
  if (more) return uncertain('It has more issue fields than were read.')
  const named: WorkflowField[] = []
  for (const name of names) {
    const field = workflowField(fields, name)
    if ('problem' in field) return uncertain(field.message)
    named.push(field)
  }
  // Any single-select holding the workflow's stages may carry tasks, named or not.
  const unmapped = fields.flatMap((field) => {
    if (field.type !== 'IssueFieldSingleSelect' || named.some((each) => each.id === field.id))
      return []
    const workflow = workflowField([field], field.name)
    return 'problem' in workflow ? [] : [workflow]
  })
  const unmappedNames = unmapped.map((field) => field.name)
  return {
    named,
    unmapped,
    summary:
      named.length > 0
        ? { kind: 'fields', names: named.map((field) => field.name), unmapped: unmappedNames }
        : unmapped.length > 0
          ? { kind: 'unmapped', names: unmappedNames }
          : { kind: 'none' }
  }
}

/**
 * An issue's field values when they were read in a form that says something: a value of another
 * kind of field comes back empty, a single-select's names its field.
 */
function readValues(values: unknown): { nodes: unknown[]; more: boolean } | null {
  const nodes = isPlainObject(values) ? values['nodes'] : null
  const pageInfo = isPlainObject(values) ? values['pageInfo'] : null
  const more = isPlainObject(pageInfo) ? pageInfo['hasNextPage'] : null
  if (!Array.isArray(nodes) || typeof more !== 'boolean') return null
  const known = nodes.every(
    (node) =>
      isPlainObject(node) &&
      (Object.keys(node).length === 0 ||
        (text(node['name']) &&
          text(node['optionId']) &&
          isPlainObject(node['field']) &&
          text(node['field']['id'])))
  )
  return known ? { nodes, more } : null
}

/**
 * Whether an issue is a task, may be one, or is an ordinary issue. A stage or CANCELLED in a named
 * field is a task; anything else in one (an option it doesn't have, two values), a value in an
 * unnamed field holding the stages, values not all read or not readable may be.
 */
function membership(values: unknown, evidence: Evidence): 'task' | 'uncertain' | 'none' {
  if (evidence.summary.kind === 'uncertain') return 'uncertain'
  const read = readValues(values)
  if (read === null) return 'uncertain'
  const stages = evidence.named.map((field) => workflowStageOf(read.nodes, field))
  if (stages.some((stage) => stage !== null && stage !== 'unknown')) return 'task'
  if (stages.includes('unknown')) return 'uncertain'
  if (evidence.unmapped.some((field) => workflowStageOf(read.nodes, field) !== null))
    return 'uncertain'
  return read.more ? 'uncertain' : 'none'
}

/**
 * Whether an issue of `repository` (answered with {@link REPOSITORY_FIELDS}) is a workflow task, may
 * be one, or is ordinary, by the same evidence Incoming goes by; `values` answered with
 * {@link ISSUE_VALUES}, `names` the workflow fields named for the repository.
 */
export function issueWorkflow(
  repository: unknown,
  values: unknown,
  names: readonly string[],
  /** Why its workflow field isn't known for sure, as for Incoming: every issue that may be a task is uncertain. */
  namesProblem: string | null
): 'task' | 'uncertain' | 'none' {
  const read = kept(repository, { viewerCanSeeIssueFields: 'value', issueFields: FIELDS })
  if (!isPlainObject(read)) return 'uncertain'
  return membership(kept(values, FIELD_VALUES), evidenceOf(read, names, namesProblem))
}

/**
 * A tracked repository's issues for the queue, from what was read for it (`repository`, kept) and
 * issues carried over from earlier reads (`carried`). Shown: open issues opened at most
 * {@link RECENT_MS} before `baselineAt`, by someone other than the account, that aren't workflow
 * tasks: new when opened since `baselineAt`, recent before. Null when it isn't in the form kept.
 */
export function incomingIssues(input: {
  account: GitHubAccount
  /** `owner/repo`. */
  repository: string
  read: Record<string, unknown>
  carried: readonly unknown[]
  /** The workflow fields named for it: by the workspace's task workflow settings, else as added to Tasks. */
  fields: readonly string[]
  /** Why its workflow field isn't known for sure; null when it is (or it has none). */
  fieldsProblem: string | null
  baselineAt: string
  /** False when its latest read failed: nothing shown was confirmed by it. */
  confirmed: boolean
}): IncomingRead | null {
  const { account, repository, read, baselineAt } = input
  const issues = connection(read['issues'])
  if (issues === null) return null
  const evidence =
    issues.nodes.length === 0 && input.carried.length === 0
      ? null
      : evidenceOf(read, input.fields, input.fieldsProblem)
  const since = Date.parse(baselineAt) - RECENT_MS
  const items: IssueItem[] = []
  const seen = new Set<number>()
  for (const [node, confirmed] of [
    ...issues.nodes.map((each) => [each, input.confirmed] as const),
    ...input.carried.map((each) => [each, false] as const)
  ]) {
    if (!isPlainObject(node)) return null
    const { number, title, excerpt, createdAt, author } = node
    if (!count(number) || number < 1 || !text(title) || !text(createdAt)) return null
    if (Number.isNaN(Date.parse(createdAt)) || (excerpt !== null && !text(excerpt))) return null
    const comments = connection(node['comments'])
    const opener = actorOf(author, account.login)
    if (comments === null || opener === null) return null
    if (seen.has(number) || opener.kind === 'self' || Date.parse(createdAt) < since) continue
    seen.add(number)
    const kind = evidence === null ? 'none' : membership(node['issueFieldValues'], evidence)
    if (kind === 'task') continue
    const replies = comments.nodes.flatMap((comment) => {
      if (!isPlainObject(comment) || !text(comment['createdAt'])) return []
      const actor = actorOf(comment['author'], account.login)
      return actor === null || actor.kind !== 'human' ? [] : [comment['createdAt']]
    })
    const responseAt = replies.toSorted().at(-1) ?? null
    items.push({
      key: `${account.host}/${repository}#${number}`,
      // Read before ids were kept: shown, never matched by name.
      id: safeNodeId(node['id']) ? node['id'] : null,
      repositoryId: safeNodeId(read['id']) ? read['id'] : null,
      kind: 'issue',
      host: account.host,
      repository,
      number,
      title: githubText(title),
      url: `https://${account.host}/${repository}/issues/${number}`,
      reason: Date.parse(createdAt) >= Date.parse(baselineAt) ? 'new-issue' : 'recent-issue',
      quote: null,
      responses: [],
      responsesPartial: comments.total > 0,
      activityAt: [createdAt, ...replies].toSorted().at(-1) ?? createdAt,
      marks: { responseAt, changeRequests: [], failingChecks: [], conflicting: false },
      author: opener.login,
      createdAt,
      excerpt: excerpt === null ? '' : githubText(excerpt),
      comments: comments.total,
      workflow: kind,
      confirmed
    })
  }
  const oldest = issues.nodes
    .flatMap((node) => (isPlainObject(node) && text(node['createdAt']) ? [node['createdAt']] : []))
    .toSorted()[0]
  return {
    items,
    evidence: evidence?.summary ?? null,
    // The newest issues are read first: past them, more may be in the window only when the oldest
    // read still is.
    partial: issues.more && oldest !== undefined && Date.parse(oldest) >= since
  }
}

/**
 * The issues of earlier reads (`earlier`, then those they carried) that a read stopping short
 * (`read`, partial) didn't reach: older than its oldest, not among its own. A complete read
 * carries nothing: what it didn't list is closed or gone.
 */
export function carriedOver(
  earlier: Record<string, unknown> | null,
  carried: readonly unknown[],
  read: Record<string, unknown>,
  partial: boolean
): unknown[] {
  if (!partial) return []
  const nodes = connection(read['issues'])?.nodes ?? []
  const numbers = new Set(nodes.map((node) => (isPlainObject(node) ? node['number'] : null)))
  const oldest = nodes
    .flatMap((node) => (isPlainObject(node) && text(node['createdAt']) ? [node['createdAt']] : []))
    .toSorted()[0]
  const before = [...(connection(earlier?.['issues'])?.nodes ?? []), ...carried]
  return before.filter(
    (node) =>
      isPlainObject(node) &&
      !numbers.has(node['number']) &&
      text(node['createdAt']) &&
      oldest !== undefined &&
      node['createdAt'] < oldest
  )
}

/** One issue's whole body and latest comments. */
export const ISSUE_DETAILS_QUERY = `query($owner:String!,$name:String!,$number:Int!){viewer{login}repository(owner:$owner,name:$name){issue(number:$number){body comments(last:20){totalCount nodes{databaseId author{__typename login}body createdAt}}}}}`

/** GitHub keeps issue bodies up to this length: the details cut nothing shorter. */
const BODY_LIMIT = 65_536

/** {@link ISSUE_DETAILS_QUERY}'s answer for the account; null when it isn't one, or for another login. */
export function issueDetails(json: string, account: GitHubAccount): IssueDetails | null {
  const raw = parse(json)
  const value = kept(raw, {
    data: {
      viewer: { login: 'value' },
      repository: { issue: { comments: { totalCount: 'value', nodes: COMMENT } } }
    }
  })
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  const repository = isPlainObject(data) ? data['repository'] : null
  const issue = isPlainObject(repository) ? repository['issue'] : null
  if (!isPlainObject(viewer) || viewer['login'] !== account.login || !isPlainObject(issue))
    return null
  // The body is read apart: the kept shape cuts texts for the queue, the details show it whole.
  const rawData = isPlainObject(raw) ? raw['data'] : null
  const rawRepository = isPlainObject(rawData) ? rawData['repository'] : null
  const rawIssue = isPlainObject(rawRepository) ? rawRepository['issue'] : null
  const body = isPlainObject(rawIssue) ? rawIssue['body'] : null
  const comments = connection(issue['comments'])
  if (comments === null || !text(body)) return null
  const responses = responsesOf(comments.nodes, 'comment', account.login)
  if (responses === null) return null
  return {
    body: redactedText(body, BODY_LIMIT),
    responses: responses.toSorted((a, b) => a.at.localeCompare(b.at)),
    responsesPartial: comments.more
  }
}
