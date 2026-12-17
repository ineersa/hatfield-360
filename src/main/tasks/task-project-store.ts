import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import type { TaskProjectOrigin } from '../../shared/task-board-api'
import { writeFileAtomic } from '../files/atomic-write'
import { credentialFreeText, safeRepository } from '../github/github-text'
import { pinsOf, trackingOf } from '../github/repository-tracking'
import { knownHost, savedAccountOf } from '../github/pull-request-attention'
import { safeLogin } from './task-workflow'

/** A repository added to Tasks for one account, with the workflow field its tasks are read by. */
export type TaskProject = { owner: string; repo: string; field: string; origin: TaskProjectOrigin }

type AccountProjects = { account: GitHubAccount; projects: TaskProject[] }

/** The most projects added for one account. */
export const TASK_PROJECT_LIMIT = 50

/** `userData/task-projects.json`: the repositories added to Tasks, per account (host and login). */
export const TASK_PROJECTS_FILE = 'task-projects.json'
const FILE_VERSION = 1
/** The GitHub view's file, where repositories were pinned with a workflow field before. */
const LEGACY_PINS_FILE = 'github-attention.json'

/** Said for every failure to read or set up the projects: what failed is never quoted. */
export const PROJECTS_UNAVAILABLE =
  'Projects added to Tasks couldn’t be read; their files on this machine were left as they are.'

class TaskProjectsUnavailable extends Error {
  constructor() {
    super(PROJECTS_UNAVAILABLE)
  }
}

const isMissing = (error: unknown): boolean =>
  isPlainObject(error) && (error['code'] === 'ENOENT' || error['code'] === 'ENOTDIR')

/** A workflow field's name kept only as it is: nothing shaped like a credential, no edge spaces. */
export const keptField = (field: unknown): field is string =>
  typeof field === 'string' &&
  field !== '' &&
  field.length <= 256 &&
  field.trim() === field &&
  credentialFreeText(field) === field

const keptAccount = (host: unknown, login: unknown): GitHubAccount | null =>
  typeof host === 'string' && knownHost(host) && safeLogin(login) ? { host, login } : null

const sameRepository = (a: Pick<TaskProject, 'owner' | 'repo'>, b: typeof a): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase()

const accountKey = ({ host, login }: GitHubAccount): string => `${host} ${login}`

/** One project as saved; null when anything in it isn't as this app writes it. */
function projectOf(value: unknown): TaskProject | null {
  if (!isPlainObject(value)) return null
  const { owner, repo, field, origin } = value
  if (typeof owner !== 'string' || typeof repo !== 'string') return null
  if (!safeRepository(`${owner}/${repo}`) || !keptField(field)) return null
  return origin === 'added' || origin === 'imported' ? { owner, repo, field, origin } : null
}

/**
 * The saved projects; null when the file isn't wholly as this app writes it, which is then left
 * alone: nothing in it is dropped and nothing is written over it.
 */
function savedProjects(text: string): AccountProjects[] | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(value) || value['version'] !== FILE_VERSION) return null
  if (value['legacyPins'] !== 'imported' || !Array.isArray(value['accounts'])) return null
  const accounts: AccountProjects[] = []
  for (const entry of value['accounts']) {
    if (!isPlainObject(entry) || !Array.isArray(entry['projects'])) return null
    const account = keptAccount(entry['host'], entry['login'])
    const projects = entry['projects'].map(projectOf)
    if (account === null || projects.some((each) => each === null)) return null
    const kept = projects.filter((each) => each !== null)
    // Written once per account and repository: a second one can't be told from the first.
    if (accounts.some((each) => accountKey(each.account) === accountKey(account))) return null
    if (
      kept.some((each, index) => kept.findIndex((other) => sameRepository(each, other)) !== index)
    )
      return null
    accounts.push({ account, projects: kept })
  }
  return accounts
}

/** The GitHub view's file version: the only one it has written. */
const LEGACY_VERSION = 1

/**
 * Whether saved pins are in the form the GitHub view writes them, each one by one: a pin may still
 * name something unsafe, which is dropped on its own; anything else is damage.
 */
const pinsWellFormed = (pins: unknown): boolean =>
  pins === undefined ||
  (Array.isArray(pins) &&
    pins.every(
      (pin) =>
        isPlainObject(pin) &&
        typeof pin['repository'] === 'string' &&
        (pin['field'] === undefined || pin['field'] === null || typeof pin['field'] === 'string')
    ))

/**
 * The repositories the GitHub view's file pinned with a workflow field, per account, as projects
 * imported once into Tasks. Null, so nothing is taken as imported, when the file isn't one the
 * GitHub view wrote (another version, no accounts) or holds damage that would hide such a pin: an
 * account entry or pin list not in the form it writes. Entries written before pins existed bring
 * nothing; an account, repository or field that isn't safe to keep is dropped on its own.
 */
function legacyProjects(text: string): AccountProjects[] | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(value) || value['version'] !== LEGACY_VERSION) return null
  if (!Array.isArray(value['accounts'])) return null
  const accounts: AccountProjects[] = []
  const seen = new Set<string>()
  for (const entry of value['accounts']) {
    if (!isPlainObject(entry)) return null
    // With tracking saved, its pins are history, never imported; tracking not as the GitHub view
    // writes it (a half missing, or damaged) could hide anything, so nothing is guessed.
    const tracking = 'tracked' in entry || 'stopped' in entry
    if (tracking ? trackingOf(entry) === null : !pinsWellFormed(entry['pins'])) return null
    const saved = savedAccountOf(entry)
    // Two entries the GitHub view keeps for one account: which one it uses isn't for Tasks to guess.
    if (saved !== null) {
      if (seen.has(accountKey(saved))) return null
      seen.add(accountKey(saved))
    }
    const pinned = tracking ? [] : pinsOf(entry['pins']).filter((pin) => pin.field !== null)
    // The GitHub view drops an entry not in its form, and writes its file again without it.
    if (saved === null) {
      if (pinned.length > 0 && keptAccount(entry['host'], entry['login']) !== null) return null
      continue
    }
    const account = keptAccount(saved.host, saved.login)
    if (account === null) continue
    const projects: TaskProject[] = []
    for (const pin of pinned) {
      const [owner, repo] = pin.repository.split('/')
      if (owner === undefined || repo === undefined || !keptField(pin.field)) continue
      const project = { owner, repo, field: pin.field, origin: 'imported' as const }
      if (
        projects.length < TASK_PROJECT_LIMIT &&
        !projects.some((each) => sameRepository(each, project))
      )
        projects.push(project)
    }
    if (projects.length > 0) accounts.push({ account, projects })
  }
  return accounts
}

/**
 * The account's projects with `project` put back as it was removed; why not, in the app's words,
 * when it is back already or the account is at the limit.
 */
export function restoredProjects(
  projects: readonly TaskProject[],
  project: TaskProject
): TaskProject[] | { refused: string } {
  if (projects.some((each) => sameRepository(each, project)))
    return { refused: 'It is in Tasks again already.' }
  if (projects.length >= TASK_PROJECT_LIMIT)
    return { refused: `At most ${TASK_PROJECT_LIMIT} projects can be added for one account.` }
  return [...projects, project]
}

/** A change of one account's projects: the projects it leaves, or null to leave them as they are. */
type ProjectChange = (projects: readonly TaskProject[]) => TaskProject[] | null

export type TaskProjectStore = {
  /**
   * Resolves once the pins of the GitHub view's file were imported, once for good, into this
   * store's file; rejects with {@link TaskProjectsUnavailable} when either file can't be read or
   * written, and tries again at the next call.
   */
  migrated: () => Promise<void>
  /** The account's projects. */
  projects: (account: GitHubAccount) => Promise<readonly TaskProject[]>
  /** Changes the account's projects, one change after another; resolves to the projects it left. */
  change: (account: GitHubAccount, change: ProjectChange) => Promise<readonly TaskProject[]>
}

/** The projects added to Tasks, kept in `folder()`'s {@link TASK_PROJECTS_FILE}. */
export function taskProjectStore(folder: () => string): TaskProjectStore {
  let accounts: Map<string, AccountProjects> | null = null
  let settling: Promise<Map<string, AccountProjects>> | null = null
  let queue: Promise<unknown> = Promise.resolve()

  const file = (): string => join(folder(), TASK_PROJECTS_FILE)

  async function write(next: Map<string, AccountProjects>): Promise<void> {
    const saved = [...next.values()].map(({ account, projects }) => ({ ...account, projects }))
    const contents = `${JSON.stringify({ version: FILE_VERSION, legacyPins: 'imported', accounts: saved })}\n`
    // Which repositories the user works on is theirs alone, at every write, its temp file included.
    await writeFileAtomic(file(), contents, { mode: 0o600 })
  }

  async function settle(): Promise<Map<string, AccountProjects>> {
    const text = await readFile(file(), 'utf8').catch((error: unknown) => {
      if (isMissing(error)) return null
      throw new TaskProjectsUnavailable()
    })
    // Present, it is used only as written: empty or damaged, it is left alone and nothing is imported.
    if (text !== null) {
      const saved = savedProjects(text)
      if (saved === null) throw new TaskProjectsUnavailable()
      return new Map(saved.map((each) => [accountKey(each.account), each]))
    }
    // Read from the file as it is, before the GitHub view writes it again: its writes wait for this.
    // Empty only as the GitHub view's own failed first write leaves it: no pins in it.
    // A failed first write here leaves no file: the atomic write creates it only whole.
    const legacy = await readFile(join(folder(), LEGACY_PINS_FILE), 'utf8').then(
      (legacyText) => (legacyText === '' ? [] : legacyProjects(legacyText)),
      (error: unknown) => (isMissing(error) ? [] : null)
    )
    if (legacy === null) throw new TaskProjectsUnavailable()
    const imported = new Map(legacy.map((each) => [accountKey(each.account), each]))
    await write(imported).catch(() => {
      throw new TaskProjectsUnavailable()
    })
    return imported
  }

  const loaded = (): Promise<Map<string, AccountProjects>> => {
    if (accounts !== null) return Promise.resolve(accounts)
    settling ??= settle().then(
      (settled) => (accounts = settled),
      (error: unknown) => {
        settling = null
        throw error
      }
    )
    return settling
  }

  return {
    migrated: async () => {
      await loaded()
    },
    projects: async (account) => (await loaded()).get(accountKey(account))?.projects ?? [],
    change: (account, change) => {
      const run = queue.then(async () => {
        const current = await loaded()
        const before = current.get(accountKey(account))?.projects ?? []
        const after = change(before)
        if (after === null) return before
        const next = new Map(current)
        if (after.length === 0) next.delete(accountKey(account))
        else next.set(accountKey(account), { account, projects: after })
        await write(next).catch(() => {
          throw new TaskProjectsUnavailable()
        })
        accounts = next
        return after
      })
      queue = run.catch(() => undefined)
      return run
    }
  }
}
