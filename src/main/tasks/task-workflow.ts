import type { Stats } from 'node:fs'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseAllDocuments } from 'yaml'
import { isPlainObject } from '../../shared/plain-object'
import {
  type TaskSourceProblem,
  WORKFLOW_STAGES,
  type WorkflowStage
} from '../../shared/task-board-api'
import { credentialFreeText, safeCursor } from '../github/github-text'
import { knownLogin } from '../github/pull-request-attention'
import { GH_TIMEOUT_MS, type GhRun, runGh, SIGNED_OUT_EXIT } from '../git/review'

/** The repository whose issues are a project's tasks, and the issue field that holds their stage. */
export type TaskWorkflowSource = { host: string; owner: string; repo: string; field: string }

/** A repository by host and name, before its workflow field is known. */
export type TaskRepositoryName = Pick<TaskWorkflowSource, 'host' | 'owner' | 'repo'>

/** Settings files are small; a bigger one is refused unread rather than parsed. */
const SETTINGS_MAX_BYTES = 256 * 1024

const SETTINGS_FILE = join('.hatfield', 'settings.yaml')

const isMissing = (error: unknown): boolean =>
  isPlainObject(error) && (error['code'] === 'ENOENT' || error['code'] === 'ENOTDIR')

/**
 * A settings file's text; null when there is none. A project's may not lead outside it through a
 * link. Failures say why in words of their own: the file's text and paths never reach a message.
 */
async function settingsText(folder: string, followLinks: boolean): Promise<string | null> {
  const file = join(folder, SETTINGS_FILE)
  const unreadable = new Error(`${SETTINGS_FILE} can't be read.`)
  let entries: [Stats, Stats]
  try {
    entries = [await lstat(join(folder, '.hatfield')), await (followLinks ? stat : lstat)(file)]
  } catch (error) {
    if (isMissing(error)) return null
    throw unreadable
  }
  const [directory, entry] = entries
  if (!followLinks && directory.isSymbolicLink())
    throw new Error(".hatfield is a link; a project's settings are read only inside it.")
  if (!entry.isFile()) throw new Error(`${SETTINGS_FILE} is not a regular file.`)
  if (entry.size > SETTINGS_MAX_BYTES)
    throw new Error(`${SETTINGS_FILE} is larger than ${SETTINGS_MAX_BYTES / 1024} KiB.`)
  try {
    return await readFile(file, 'utf8')
  } catch {
    throw unreadable
  }
}

/** Hatfield's layering: maps merge per key; a list, an empty map or a scalar replaces whole. */
function overlay(base: Record<string, unknown>, layer: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(layer)) {
    const current = base[key]
    if (isPlainObject(value) && Object.keys(value).length > 0 && isPlainObject(current)) {
      const merged = { ...current }
      overlay(merged, value)
      base[key] = merged
    } else base[key] = value
  }
}

/** The `task_workflow` settings of one or more settings.yaml texts, lowest layer first; data only. */
export function taskWorkflowSettings(texts: readonly string[]): TaskWorkflowSource | null {
  const merged: Record<string, unknown> = {}
  for (const text of texts) {
    // The parser's messages quote the file, which may hold secrets: they are neither logged
    // (logLevel silent keeps warnings from process.emitWarning) nor passed on.
    const invalid = new Error('settings.yaml is not valid YAML, or repeats a key.')
    let layer: unknown
    try {
      // Duplicate keys are errors (uniqueKeys); no tag or alias runs anything.
      const documents = parseAllDocuments(text, { uniqueKeys: true, logLevel: 'silent' })
      if (!Array.isArray(documents) || documents.length > 1) throw invalid
      const [document] = documents
      if (document !== undefined && (document.errors.length > 0 || document.warnings.length > 0))
        throw invalid
      layer = document?.toJS({ maxAliasCount: 100 }) ?? null
    } catch {
      throw invalid
    }
    if (layer === null || layer === undefined) continue
    if (!isPlainObject(layer)) throw new Error('settings.yaml is not a map of settings.')
    overlay(merged, layer)
  }
  const extensions = merged['extensions']
  const settings = isPlainObject(extensions) ? extensions['settings'] : undefined
  const workflow = isPlainObject(settings) ? settings['task_workflow'] : undefined
  if (workflow === undefined || workflow === null) return null
  if (!isPlainObject(workflow)) throw new Error('task_workflow is not a map of settings.')
  const { repository, workflow_field: field = 'Workflow' } = workflow
  if (repository === undefined || repository === null || repository === '') return null
  const named =
    typeof repository === 'string'
      ? /^(?:(?<host>[a-zA-Z0-9.-]+)\/)?(?<owner>[a-zA-Z0-9_.-]+)\/(?<repo>[a-zA-Z0-9_.-]+)$/.exec(
          repository
        )?.groups
      : undefined
  const owner = named?.['owner']
  const repo = named?.['repo']
  if (owner === undefined || repo === undefined)
    throw new Error('task_workflow.repository is not [HOST/]OWNER/REPO.')
  if (typeof field !== 'string' || field.trim() === '' || field.length > 256)
    throw new Error('task_workflow.workflow_field is not a field name.')
  // Both are sent to GitHub and shown: a credential pasted into either goes no further.
  if (typeof repository !== 'string' || credentialFreeText(repository) !== repository)
    throw new Error('task_workflow.repository looks like a credential.')
  if (credentialFreeText(field) !== field)
    throw new Error('task_workflow.workflow_field looks like a credential.')
  const host = (named?.['host'] ?? 'github.com').toLowerCase()
  // gh signs its requests with the user's token: only GitHub's own hosts are asked.
  if (host !== 'github.com' && !/^[a-z0-9-]+\.ghe\.com$/.test(host))
    throw new Error(
      'task_workflow.repository names a host other than github.com or a ghe.com tenant.'
    )
  return { host, owner, repo, field }
}

/**
 * The task workflow a project folder configures in `.hatfield/settings.yaml`, over the user's
 * `~/.hatfield/settings.yaml`, as Hatfield layers them; null without one. Read as data: no hook,
 * command or agent runs. Throws, saying why, when the configuration can't be used.
 */
export async function taskWorkflowSource(
  folder: string,
  home = homedir()
): Promise<TaskWorkflowSource | null> {
  const root = await realpath(folder).catch(() => {
    throw new Error('The project folder can’t be read.')
  })
  const project = await settingsText(root, false)
  const user = home === '' ? null : await settingsText(home, true)
  return taskWorkflowSettings([user, project].filter((text) => text !== null))
}

/** The workflow field: a single-select issue field and its options. */
export type WorkflowField = { id: string; name: string; options: { id: string; name: string }[] }

/** An issue field of a repository, of any type. */
export type IssueField = {
  type: string
  id: string
  name: string
  options: { id: string; name: string }[]
}

type IssueFieldPage = {
  viewer: string
  /** `owner/repo` as GitHub answers: a renamed or moved repository answers under its new name. */
  repository: string
  fields: IssueField[]
  /** The cursor of the next page; null on the last. */
  next: string | null
}

/** The fields of an issue field node that {@link issueFieldsOf} reads. */
export const ISSUE_FIELD_NODE = `__typename ...on IssueFieldSingleSelect{id name options{id name}}...on IssueFieldMultiSelect{id name}...on IssueFieldText{id name}...on IssueFieldNumber{id name}...on IssueFieldDate{id name}`

/** What a page of a repository's `issueFields` is read with, as {@link fieldPageOf} reads it. */
export const ISSUE_FIELDS = `pageInfo{hasNextPage endCursor}nodes{${ISSUE_FIELD_NODE}}`

const ISSUE_FIELDS_QUERY = `query($owner:String!,$name:String!,$cursor:String){viewer{login}repository(owner:$owner,name:$name){nameWithOwner viewerCanSeeIssueFields issueFields(first:100,after:$cursor){${ISSUE_FIELDS}}}}`

const text = (value: unknown): value is string => typeof value === 'string'

/** A login as the GitHub view keeps it (managed users' underscore, never a credential's shape). */
export const safeLogin = (value: unknown): value is string =>
  text(value) && value.length <= 100 && knownLogin(value)

function option(value: unknown): { id: string; name: string } | null {
  return isPlainObject(value) && text(value['id']) && text(value['name'])
    ? { id: value['id'], name: value['name'] }
    : null
}

/** One page of ISSUE_FIELDS_QUERY's answer; 'hidden' when the account can't see the fields; null for anything else. */
export function parseIssueFieldPage(json: string): IssueFieldPage | 'hidden' | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const data = isPlainObject(value) ? value['data'] : null
  const viewer = isPlainObject(data) ? data['viewer'] : null
  // The viewer is passed on with the field: one shaped like a credential is never kept.
  if (!isPlainObject(data) || !isPlainObject(viewer) || !safeLogin(viewer['login'])) return null
  // Read with errors, it may lack fields without saying so.
  if (isPlainObject(value) && value['errors'] !== undefined) return null
  return fieldPageOf(viewer['login'], data['repository'])
}

/** The issue fields asked for at once. */
const ISSUE_FIELD_PAGE = 100

/**
 * A page of a repository's issue fields, as `viewer` read it; as {@link parseIssueFieldPage} says it.
 * One that doesn't say the account sees them, or where more of them are, is none.
 */
export function fieldPageOf(viewer: string, repository: unknown): IssueFieldPage | 'hidden' | null {
  if (!isPlainObject(repository)) return null
  if (!text(repository['nameWithOwner'])) return null
  if (repository['viewerCanSeeIssueFields'] === false) return 'hidden'
  if (repository['viewerCanSeeIssueFields'] !== true) return null
  const connection = repository['issueFields']
  if (!isPlainObject(connection) || !Array.isArray(connection['nodes'])) return null
  if (connection['nodes'].length > ISSUE_FIELD_PAGE) return null
  const pageInfo = connection['pageInfo']
  if (!isPlainObject(pageInfo) || typeof pageInfo['hasNextPage'] !== 'boolean') return null
  const next = pageInfo['hasNextPage'] ? pageInfo['endCursor'] : null
  if (pageInfo['hasNextPage'] && !safeCursor(next)) return null
  const fields = issueFieldsOf(connection['nodes'])
  return fields === null
    ? null
    : {
        viewer,
        repository: repository['nameWithOwner'],
        fields,
        next: safeCursor(next) ? next : null
      }
}

/** A repository's `issueFields { nodes }` as read; null when any of them isn't in the form asked for. */
export function issueFieldsOf(nodes: unknown[]): IssueField[] | null {
  const fields: IssueField[] = []
  for (const node of nodes) {
    if (!isPlainObject(node) || !text(node['__typename']) || !text(node['id'])) return null
    if (!text(node['name'])) return null
    const options = Array.isArray(node['options']) ? node['options'].map(option) : []
    if (options.some((each) => each === null)) return null
    fields.push({
      type: node['__typename'],
      id: node['id'],
      name: node['name'],
      options: options.filter((each) => each !== null)
    })
  }
  return fields
}

/** A workflow field problem, in words for the user. */
export type WorkflowProblem = { problem: TaskSourceProblem; message: string }

/** The issue field named `name` among a repository's, when it can hold the workflow's stages. */
export function workflowField(
  fields: readonly IssueField[],
  name: string
): WorkflowField | WorkflowProblem {
  const named = fields.filter((field) => field.name === name)
  const [field] = named
  if (field === undefined)
    return { problem: 'no-field', message: `No issue field is named ${name}.` }
  if (named.length > 1)
    return {
      problem: 'ambiguous-field',
      message: `${named.length} issue fields are named ${name}.`
    }
  if (field.type !== 'IssueFieldSingleSelect')
    return { problem: 'unsupported-field', message: `${name} is not a single-select field.` }
  const names = field.options.map((each) => each.name)
  if (new Set(names).size !== names.length)
    return { problem: 'ambiguous-field', message: `${name} has options with the same name.` }
  const missing = TASK_STATUSES.filter((status) => !names.includes(status))
  if (missing.some((status) => status !== 'CANCELLED'))
    return {
      problem: 'unsupported-field',
      message: `${name} has no ${missing.join(', ')} option.`
    }
  return { id: field.id, name: field.name, options: field.options }
}

/** Every value the workflow writes, the stages and CANCELLED, as the workflow spells them. */
const TASK_STATUSES = [...WORKFLOW_STAGES, 'CANCELLED'] as const

/** The field's options that are none of the workflow's values. */
export const otherOptions = (field: WorkflowField): string[] =>
  field.options
    .map((each) => each.name)
    .filter((name) => !TASK_STATUSES.some((status) => status === name))

/**
 * Where an issue stands in the workflow, from its GraphQL `issueFieldValues { nodes }`: a stage,
 * CANCELLED, 'unknown' for an option that is none of them, or null when the field isn't set.
 */
export function workflowStageOf(
  issueFieldValues: unknown,
  field: WorkflowField
): WorkflowStage | 'CANCELLED' | 'unknown' | null {
  const nodes: unknown = isPlainObject(issueFieldValues)
    ? issueFieldValues['nodes']
    : issueFieldValues
  if (!Array.isArray(nodes)) return null
  const values = nodes.filter(
    (node): node is Record<string, unknown> =>
      isPlainObject(node) && isPlainObject(node['field']) && node['field']['id'] === field.id
  )
  const [value] = values
  if (value === undefined) return null
  if (values.length > 1) return 'unknown'
  const selected = field.options.find((each) => each.id === value['optionId'])
  if (selected === undefined || selected.name !== value['name']) return 'unknown'
  return TASK_STATUSES.find((status) => status === selected.name) ?? 'unknown'
}

export const inaccessible = (host: string): WorkflowProblem => ({
  problem: 'inaccessible',
  message: `The signed-in account can't read the repository on ${host}.`
})

export const hiddenFields = (source: TaskRepositoryName): WorkflowProblem => ({
  problem: 'inaccessible',
  message: `The signed-in account can't see ${source.owner}/${source.repo}'s issue fields.`
})

/** Why a `gh` call failed. */
export function ghProblem(run: GhRun, host: string): WorkflowProblem {
  const output = `${run.stdout}\n${run.stderr}`
  if (run.timedOut)
    return {
      problem: 'unavailable',
      message: `gh did not answer within ${GH_TIMEOUT_MS / 1000} s.`
    }
  if (run.exitCode === SIGNED_OUT_EXIT || /HTTP 401|Bad credentials/i.test(output))
    return { problem: 'signed-out', message: `gh isn't signed in to ${host}: run gh auth login.` }
  // GraphQL refusals come back as JSON on stdout: an unknown or private repository is NOT_FOUND.
  if (/"type":\s*"(NOT_FOUND|FORBIDDEN)"/.test(run.stdout)) return inaccessible(host)
  // gh's own output isn't passed on: it may quote requests, URLs or configuration.
  if (/rate limit|HTTP 429/i.test(output))
    return {
      problem: 'unavailable',
      message: 'GitHub’s API rate limit is reached; try again later.'
    }
  if (
    /HTTP 5\d\d|could not resolve host|no such host|dial tcp|connection (?:refused|reset)|network is unreachable|i\/o timeout|TLS handshake/i.test(
      output
    )
  )
    return { problem: 'unavailable', message: `gh couldn’t reach ${host}.` }
  return { problem: 'failed', message: `gh couldn’t read from ${host} (exit ${run.exitCode}).` }
}

/**
 * Why a page of issue fields isn't the configured repository's for one account: a renamed or
 * moved repository answers under its new name, and every page must be the first page's account's.
 */
export function pageMismatch(
  page: Pick<IssueFieldPage, 'viewer' | 'repository'>,
  source: TaskRepositoryName,
  viewer: string | null
): WorkflowProblem | null {
  if (page.repository.toLowerCase() !== `${source.owner}/${source.repo}`.toLowerCase())
    return {
      problem: 'inaccessible',
      message: `${source.owner}/${source.repo} answers under another name; update the configured repository.`
    }
  if (viewer !== null && page.viewer !== viewer)
    return {
      problem: 'account-changed',
      message: 'The signed-in gh account changed while the tasks were read.'
    }
  return null
}

/** At most this many pages of issue fields are read: 500 fields. */
const ISSUE_FIELD_PAGES = 5

/** A repository's issue fields and the signed-in account, asked of GitHub read-only. */
async function readIssueFields(
  gh: string,
  root: string,
  source: TaskRepositoryName
): Promise<{ fields: IssueField[]; viewer: string } | WorkflowProblem> {
  const fields: IssueField[] = []
  let viewer = ''
  let cursor: string | null = null
  const followed = new Set<string>()
  for (let page = 0; page < ISSUE_FIELD_PAGES; page++) {
    const run = await runGh(gh, root, [
      'api',
      'graphql',
      '--hostname',
      source.host,
      // -f passes text as is; -F would read a value starting with @ as a file.
      '-f',
      `owner=${source.owner}`,
      '-f',
      `name=${source.repo}`,
      ...(cursor === null ? [] : ['-f', `cursor=${cursor}`]),
      '-f',
      `query=${ISSUE_FIELDS_QUERY}`
    ])
    if (run.timedOut || run.exitCode !== 0) return ghProblem(run, source.host)
    const parsed = parseIssueFieldPage(run.stdout)
    if (parsed === 'hidden') return hiddenFields(source)
    // A page leading back to one already read never ends the list.
    if (parsed === null || (parsed.next !== null && followed.has(parsed.next)))
      return { problem: 'failed', message: 'GitHub answered in a form this app does not know.' }
    const mismatch = pageMismatch(parsed, source, viewer === '' ? null : viewer)
    if (mismatch !== null) return mismatch
    viewer = parsed.viewer
    fields.push(...parsed.fields)
    cursor = parsed.next
    if (cursor === null) return { fields, viewer }
    followed.add(cursor)
  }
  return {
    problem: 'failed',
    message: `${source.owner}/${source.repo} has more than ${ISSUE_FIELD_PAGES * 100} issue fields.`
  }
}

/**
 * A source's workflow field and the signed-in account GitHub confirmed it for, or why it didn't:
 * with the account, when one read the fields and none of them is the workflow's.
 */
export type WorkflowConfirmation =
  | { field: WorkflowField; viewer: string }
  | (WorkflowProblem & { viewer?: string })

/** The source's workflow field and the signed-in account, asked of GitHub read-only. */
export async function resolveWorkflowField(
  gh: string,
  root: string,
  source: TaskWorkflowSource
): Promise<WorkflowConfirmation> {
  const read = await readIssueFields(gh, root, source)
  if ('problem' in read) return read
  const field = workflowField(read.fields, source.field)
  return 'problem' in field ? { ...field, viewer: read.viewer } : { field, viewer: read.viewer }
}

/**
 * The one issue field among a repository's that can hold the workflow's stages: none, or more
 * than one, is a problem named in the app's words.
 */
export function detectedWorkflowField(
  fields: readonly IssueField[],
  repository: string
): WorkflowField | WorkflowProblem {
  // Each field on its own: two that could hold the stages are two, even under one name.
  const usable = fields.filter((field) => !('problem' in workflowField([field], field.name)))
  const [only] = usable
  if (only === undefined)
    return {
      problem: 'no-field',
      message: `${repository} has no single-select issue field with the TODO, IN-PROGRESS, CODE-REVIEW and DONE options.`
    }
  // Read by its name later, it must be the only field so named.
  const named = workflowField(fields, only.name)
  if (usable.length > 1 || 'problem' in named)
    return {
      problem: 'ambiguous-field',
      message: `More than one of ${repository}’s issue fields can hold the workflow’s stages, or shares a name with one. Name one in a project’s task workflow settings instead.`
    }
  return named
}

/** The repository's one workflow field and the signed-in account, asked of GitHub read-only. */
export async function detectWorkflowField(
  gh: string,
  root: string,
  source: TaskRepositoryName
): Promise<WorkflowConfirmation> {
  const read = await readIssueFields(gh, root, source)
  if ('problem' in read) return read
  const field = detectedWorkflowField(read.fields, `${source.owner}/${source.repo}`)
  return 'problem' in field ? { ...field, viewer: read.viewer } : { field, viewer: read.viewer }
}
