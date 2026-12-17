import { app } from 'electron'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import type { TaskProjectChange, TaskProjectCheck } from '../../shared/task-board-api'
import { findGh } from '../git/review'
import { safeRepository } from '../github/github-text'
import { knownHost, knownLogin, signedInAccounts } from '../github/pull-request-attention'
import { featureBoundary } from '../settings/feature-context'
import { type AddedTaskSource, repositoryId, type SourcesNow } from './task-board'
import {
  keptField,
  PROJECTS_UNAVAILABLE,
  TASK_PROJECT_LIMIT,
  type TaskProject,
  taskProjectStore
} from './task-project-store'
import {
  detectWorkflowField,
  resolveWorkflowField,
  type TaskRepositoryName,
  taskWorkflowSource
} from './task-workflow'

const store = taskProjectStore(() => app.getPath('userData'))

/**
 * Resolves once the GitHub view's legacy pins with a workflow field were imported into Tasks, once
 * for good; rejects, saying only {@link PROJECTS_UNAVAILABLE}, when they couldn't be. Main-only:
 * nothing may change or retire those pins before it resolves.
 */
export const taskProjectsMigrated = (): Promise<void> => store.migrated()

/** The projects added for the accounts gh confirms now; none, saying why, when they can't be read. */
export async function addedTaskSources(): Promise<Pick<SourcesNow, 'added' | 'addedProblem'>> {
  try {
    await store.migrated()
    const gh = await findGh(homedir())
    const signedIn = gh === null ? [] : await signedInAccounts(gh)
    if (!Array.isArray(signedIn)) return { added: [], addedProblem: null }
    const lists = await Promise.all(
      signedIn.map(async (account) =>
        (await store.projects(account)).map((project): AddedTaskSource => ({
          source: {
            host: account.host,
            owner: project.owner,
            repo: project.repo,
            field: project.field
          },
          viewer: account.login,
          origin: project.origin
        }))
      )
    )
    return { added: lists.flat(), addedProblem: null }
  } catch {
    return { added: [], addedProblem: PROJECTS_UNAVAILABLE }
  }
}

/** `owner/repo`, or `host/owner/repo` on a ghe.com tenant: as typed, or as the board's `id`. */
function typedRepository(value: unknown): TaskRepositoryName | null {
  if (typeof value !== 'string') return null
  const parts = value.trim().split('/')
  const [host, owner, repo] =
    parts.length === 2 ? ['github.com', ...parts] : parts.length === 3 ? parts : []
  if (host === undefined || owner === undefined || repo === undefined) return null
  const lower = host.toLowerCase()
  return knownHost(lower) && safeRepository(`${owner}/${repo}`)
    ? { host: lower, owner, repo }
    : null
}

const sameRepository = (
  project: Pick<TaskProject, 'owner' | 'repo'>,
  other: typeof project
): boolean =>
  project.owner.toLowerCase() === other.owner.toLowerCase() &&
  project.repo.toLowerCase() === other.repo.toLowerCase()

const problem = (message: string): { status: 'problem'; message: string } => ({
  status: 'problem',
  message
})

const TYPED = 'Name the repository as owner/repo, or host/owner/repo on a ghe.com tenant.'

/**
 * What adding the typed repository would show, read-only: its workflow field as a workspace
 * project's settings name it, else its one issue field that can hold the stages, and the signed-in
 * account GitHub reads it as. Nothing is written, on GitHub or in any settings.
 */
export async function checkTaskProject(
  request: unknown,
  folders: readonly string[]
): Promise<TaskProjectCheck> {
  const typed = typedRepository(isPlainObject(request) ? request['repository'] : null)
  if (typed === null) return problem(TYPED)
  const name = `${typed.owner}/${typed.repo}`
  try {
    await store.migrated()
  } catch {
    return problem(PROJECTS_UNAVAILABLE)
  }
  const named: { project: string; field: string }[] = []
  for (const folder of folders) {
    // A folder whose settings can't be used names nothing here; Tasks says why elsewhere.
    const source = await taskWorkflowSource(folder).catch(() => null)
    if (source !== null && source.host === typed.host && sameRepository(source, typed))
      named.push({ project: basename(folder), field: source.field })
  }
  const fields = [...new Set(named.map((each) => each.field))]
  if (fields.length > 1)
    return problem(`Workspace projects name different workflow fields for ${name}.`)
  const [workspaceField] = fields
  const gh = await findGh(homedir())
  if (gh === null) return problem('gh, the GitHub CLI, is not on your shell’s PATH.')
  const resolved =
    workspaceField === undefined
      ? await detectWorkflowField(gh, homedir(), typed)
      : await resolveWorkflowField(gh, homedir(), { ...typed, field: workspaceField })
  if ('problem' in resolved) return problem(resolved.message)
  const { viewer, field } = resolved
  if (!knownLogin(viewer) || !keptField(field.name))
    return problem('GitHub answered in a form this app does not know.')
  let existing: readonly TaskProject[]
  try {
    existing = await store.projects({ host: typed.host, login: viewer })
  } catch {
    return problem(PROJECTS_UNAVAILABLE)
  }
  if (existing.some((each) => sameRepository(each, typed)))
    return problem(`${name} is already added to Tasks for ${viewer}.`)
  if (existing.length >= TASK_PROJECT_LIMIT)
    return problem(`At most ${TASK_PROJECT_LIMIT} projects can be added for one account.`)
  return {
    status: 'ready',
    preview: {
      id: repositoryId({ ...typed, field: field.name }),
      host: typed.host,
      name,
      field: field.name,
      fieldFrom: workspaceField === undefined ? 'repository' : 'workspace',
      account: viewer,
      workspace: [...new Set(named.map((each) => each.project))]
    }
  }
}

/** Adds what a check previewed, when checking it again finds the same field and account. */
export async function addTaskProject(
  request: unknown,
  folders: readonly string[]
): Promise<TaskProjectChange> {
  if (!isPlainObject(request)) throw new Error('Invalid task project request.')
  const { repository, field, account } = request
  const typed = typedRepository(repository)
  if (typed === null || typeof field !== 'string' || typeof account !== 'string')
    throw new Error('Invalid task project request.')
  const check = await checkTaskProject({ repository }, folders)
  if (check.status === 'problem') return check
  if (check.preview.field !== field || check.preview.account !== account)
    return problem('It changed since it was checked: check it again.')
  const project: TaskProject = { owner: typed.owner, repo: typed.repo, field, origin: 'added' }
  return changed({ host: typed.host, login: account }, (projects) => {
    featureBoundary()
    return projects.some((each) => sameRepository(each, project)) ||
      projects.length >= TASK_PROJECT_LIMIT
      ? null
      : [...projects, project]
  })
}

/** Projects removed in this session, for Undo: by account and repository. */
const removed = new Map<string, TaskProject>()

const removalKey = (account: GitHubAccount, repository: TaskRepositoryName): string =>
  JSON.stringify([
    account.host,
    account.login,
    repository.owner.toLowerCase(),
    repository.repo.toLowerCase()
  ])

function removalRequest(
  request: unknown
): { account: GitHubAccount; repository: TaskRepositoryName } | null {
  if (!isPlainObject(request)) return null
  const repository = typedRepository(request['id'])
  const login = request['account']
  return repository === null || typeof login !== 'string' || !knownLogin(login)
    ? null
    : { account: { host: repository.host, login }, repository }
}

async function changed(
  account: GitHubAccount,
  change: Parameters<typeof store.change>[1]
): Promise<TaskProjectChange> {
  try {
    await store.change(account, change)
    return { status: 'done' }
  } catch {
    // Tasks turned off meanwhile stops here; any other failure is said in the app's words.
    featureBoundary()
    return problem(PROJECTS_UNAVAILABLE)
  }
}

/** Removes an added project for the account, on this machine only; workspace projects stay. */
export async function removeTaskProject(request: unknown): Promise<TaskProjectChange> {
  const asked = removalRequest(request)
  if (asked === null) throw new Error('Invalid task project request.')
  let taken: TaskProject | undefined
  const result = await changed(asked.account, (projects) => {
    featureBoundary()
    taken = projects.find((each) => sameRepository(each, asked.repository))
    return taken === undefined ? null : projects.filter((each) => each !== taken)
  })
  if (result.status === 'problem') return result
  if (taken === undefined) return problem('It isn’t added to Tasks any more.')
  removed.set(removalKey(asked.account, asked.repository), taken)
  return result
}

/** Puts back a project removed in this session, as it was. */
export async function restoreTaskProject(request: unknown): Promise<TaskProjectChange> {
  const asked = removalRequest(request)
  if (asked === null) throw new Error('Invalid task project request.')
  const key = removalKey(asked.account, asked.repository)
  const held = removed.get(key)
  if (held === undefined) return problem('There is nothing to undo.')
  const result = await changed(asked.account, (projects) => {
    featureBoundary()
    return projects.some((each) => sameRepository(each, held)) ||
      projects.length >= TASK_PROJECT_LIMIT
      ? null
      : [...projects, held]
  })
  if (result.status === 'done') removed.delete(key)
  return result
}

/** Tasks turned off: nothing removed before can be undone. */
export function forgetRemovedProjects(): void {
  removed.clear()
}
