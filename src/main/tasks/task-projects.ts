import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import type {
  AnsweringAccount,
  TaskProjectChange,
  TaskProjectCheck,
  TaskProjectRemoval
} from '../../shared/task-board-api'
import { findGh } from '../git/review'
import { credentialFreeText, safeRepository } from '../github/github-text'
import { confirmedGh, knownHost, signedInAccounts } from '../github/pull-request-attention'
import { featureBoundary } from '../settings/feature-context'
import { type AddedTaskSource, repositoryId, type SourcesNow } from './task-board'
import {
  keptField,
  PROJECTS_UNAVAILABLE,
  restoredProjects,
  TASK_PROJECT_LIMIT,
  type TaskProject,
  taskProjectStore
} from './task-project-store'
import {
  detectWorkflowField,
  resolveWorkflowField,
  safeLogin,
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

/**
 * The workflow field of each project added to Tasks for the account, by `owner/repo` in lower case:
 * read-only, on this machine, for the GitHub view to tell tasks from issues. Main-only: nothing is
 * asked of gh or GitHub, and no project is added, changed or removed. Rejects, saying only
 * {@link PROJECTS_UNAVAILABLE}, when they can't be read.
 */
export async function taskProjectFields(account: GitHubAccount): Promise<Map<string, string>> {
  await store.migrated()
  const projects = await store.projects(account)
  return new Map(
    projects.map((project) => [`${project.owner}/${project.repo}`.toLowerCase(), project.field])
  )
}

/** The accounts gh confirmed signed in last, in memory only; null before it has, or once Tasks is off. */
let remembered: readonly GitHubAccount[] | null = null

async function accountsNow(): Promise<readonly GitHubAccount[]> {
  const gh = await findGh(homedir())
  const listed = gh === null ? [] : await signedInAccounts(gh)
  // Tasks turned off meanwhile remembers nothing.
  featureBoundary()
  const signedIn = Array.isArray(listed) ? listed.filter((each) => safeLogin(each.login)) : []
  remembered = Array.isArray(listed) && gh !== null ? signedIn : null
  // An Undo never outlives its account being the signed-in one.
  const held = undoable
  if (held !== null && !signedIn.some((each) => sameAccount(each, held.account))) undoable = null
  return signedIn
}

/**
 * The projects added for the accounts gh confirms now, or with `accounts` 'remembered' for those it
 * confirmed last, when it has (see TaskSources); none, saying why, when they can't be read.
 */
export async function addedTaskSources(
  accounts?: 'remembered'
): Promise<Pick<SourcesNow, 'added' | 'addedProblem'>> {
  try {
    await store.migrated()
    const signedIn = (accounts === 'remembered' ? remembered : null) ?? (await accountsNow())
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

/** {@link problem}, with the account that answered: what was listed for another is no longer its. */
const answeredBy = (account: AnsweringAccount, message: string) => ({
  ...problem(message),
  account
})

const TYPED = 'Name the repository as owner/repo, or host/owner/repo on a ghe.com tenant.'

/** Said alike for no gh, another account and a failed check: nothing tells which, or what is kept. */
const UNCONFIRMED =
  'gh doesn’t confirm this account is signed in now: refresh Tasks, then try again.'

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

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
  const answering = (login: string | null): AnsweringAccount => ({ host: typed.host, login })
  if ('problem' in resolved) {
    const nobody = resolved.problem === 'signed-out' || resolved.problem === 'account-changed'
    return resolved.viewer === undefined && !nobody
      ? problem(resolved.message)
      : answeredBy(answering(resolved.viewer ?? null), resolved.message)
  }
  const { viewer, field } = resolved
  if (!safeLogin(viewer) || !keptField(field.name))
    return problem('GitHub answered in a form this app does not know.')
  // Only an account gh confirms signed in now has its projects looked at.
  if ((await confirmedGh({ host: typed.host, login: viewer })) === null)
    return answeredBy(answering(null), UNCONFIRMED)
  let existing: readonly TaskProject[]
  try {
    existing = await store.projects({ host: typed.host, login: viewer })
  } catch {
    return problem(PROJECTS_UNAVAILABLE)
  }
  if (existing.some((each) => sameRepository(each, typed)))
    return answeredBy(answering(viewer), `${name} is already added to Tasks for ${viewer}.`)
  if (existing.length >= TASK_PROJECT_LIMIT)
    return answeredBy(
      answering(viewer),
      `At most ${TASK_PROJECT_LIMIT} projects can be added for one account.`
    )
  return {
    status: 'ready',
    preview: {
      id: repositoryId({ ...typed, field: field.name }),
      host: typed.host,
      name,
      field: field.name,
      fieldFrom: workspaceField === undefined ? 'repository' : 'workspace',
      account: viewer,
      workspace: [...new Set(named.map((each) => credentialFreeText(each.project)))]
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
  if (typed === null || typeof field !== 'string' || !safeLogin(account))
    throw new Error('Invalid task project request.')
  if ((await confirmedGh({ host: typed.host, login: account })) === null)
    return answeredBy({ host: typed.host, login: null }, UNCONFIRMED)
  const check = await checkTaskProject({ repository }, folders)
  if (check.status === 'problem') return check
  if (check.preview.field !== field || check.preview.account !== account)
    return answeredBy(
      { host: typed.host, login: check.preview.account },
      'It changed since it was checked: check it again.'
    )
  const project: TaskProject = { owner: typed.owner, repo: typed.repo, field, origin: 'added' }
  return changed({ host: typed.host, login: account }, (projects) => {
    featureBoundary()
    return projects.some((each) => sameRepository(each, project)) ||
      projects.length >= TASK_PROJECT_LIMIT
      ? null
      : [...projects, project]
  })
}

/**
 * The latest removal, which alone can be undone, with the token handed out for it and the account
 * it was made for: none once another is made, Tasks is turned off or that account isn't signed in.
 */
let undoable: { token: string; account: GitHubAccount; project: TaskProject } | null = null

function removalRequest(
  request: unknown
): { account: GitHubAccount; repository: TaskRepositoryName } | null {
  if (!isPlainObject(request)) return null
  const repository = typedRepository(request['id'])
  const login = request['account']
  return repository === null || !safeLogin(login)
    ? null
    : { account: { host: repository.host, login }, repository }
}

/** Changes the account's projects; what the change found is said by `found`, in the app's words. */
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

/**
 * Removes an added project for the account, on this machine only; workspace projects stay. The
 * account must be the one gh confirms signed in now, before anything of its projects is looked at.
 */
export async function removeTaskProject(request: unknown): Promise<TaskProjectRemoval> {
  const asked = removalRequest(request)
  if (asked === null) throw new Error('Invalid task project request.')
  if ((await confirmedGh(asked.account)) === null) return problem(UNCONFIRMED)
  let taken: TaskProject | undefined
  const result = await changed(asked.account, (projects) => {
    featureBoundary()
    taken = projects.find((each) => sameRepository(each, asked.repository))
    return taken === undefined ? null : projects.filter((each) => each !== taken)
  })
  if (result.status === 'problem') return result
  if (taken === undefined) return problem('It isn’t added to Tasks any more.')
  const token = randomUUID()
  undoable = { token, account: asked.account, project: taken }
  return { status: 'removed', undo: token }
}

const NOTHING_TO_UNDO = 'There is nothing to undo.'

/**
 * Puts back the latest removal, as it was, for the token handed out for it, while its account is
 * still the one gh confirms signed in. Anything short of putting it back is no success.
 */
export async function restoreTaskProject(request: unknown): Promise<TaskProjectChange> {
  const token = isPlainObject(request) ? request['undo'] : null
  if (typeof token !== 'string') throw new Error('Invalid task project request.')
  const held = undoable
  if (held === null || held.token !== token) return problem(NOTHING_TO_UNDO)
  if ((await confirmedGh(held.account)) === null) {
    if (undoable === held) undoable = null
    return problem(UNCONFIRMED)
  }
  if (undoable !== held) return problem(NOTHING_TO_UNDO)
  let refused: string | null = null
  const result = await changed(held.account, (projects) => {
    featureBoundary()
    const restored = restoredProjects(projects, held.project)
    if (Array.isArray(restored)) return restored
    refused = restored.refused
    return null
  })
  if (undoable === held) undoable = null
  if (result.status === 'problem') return result
  return refused === null ? result : problem(refused)
}

/** Tasks turned off: nothing removed before can be undone, and no account is remembered. */
export function forgetTaskAccounts(): void {
  undoable = null
  remembered = null
}
