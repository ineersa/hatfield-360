import { isPlainObject } from '../../shared/plain-object'
import type { GhRun } from '../git/review'
import { safeRepository } from './github-text'
import { problemOf } from './incoming-sources'
import { knownHost } from './pull-request-attention'

/**
 * A read-only REST path of a repository: `repos/owner/repo`, then fixed lower-case segments or
 * ids, then numeric query values only. Nothing in it can be read by gh as a flag, a file or a host.
 */
const REST_PATH =
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/(?:[a-z_]+|[1-9]\d{0,15}))*(?:\?[a-z_]+=\d{1,4}(?:&[a-z_]+=\d{1,4})*)?$/

/**
 * `gh api` arguments of one GET of `path` on the account's host: GET named, so no field can turn it
 * into a write; no pagination, input, headers or fields from anything read. Null for a host or path
 * not in that form.
 */
export function restGetArgs(host: string, path: string): string[] | null {
  if (!knownHost(host) || !REST_PATH.test(path)) return null
  const [, owner = '', name = ''] = path.split(/[/?]/)
  if (!safeRepository(`${owner}/${name}`)) return null
  return ['api', '--hostname', host, '--method', 'GET', path]
}

/** Why a REST read failed, in fixed kinds: GitHub's and gh's words stay here. */
export type RestProblem = 'cannot-read' | 'rate-limited' | 'offline' | 'failed'

/**
 * A failed `gh api` read by its kind. GitHub answers 404 for a repository it doesn't show the
 * account as for one that doesn't exist, and 403 for more than access: either is only "can't read".
 */
export function restProblem(run: GhRun): RestProblem {
  const problem = problemOf(run)
  if (problem.kind !== 'failed') return problem.kind
  return /\(HTTP (?:403|404|410|451)\)/.test(run.stderr) ? 'cannot-read' : 'failed'
}

export function parsed(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/** A positive id or count GitHub gives. */
export const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** The repository GitHub answered for, by its id and the name it has now. */
export type RepositoryIdentity = { id: number; repository: string }

export type IdentityAnswer =
  | { kind: 'repository'; identity: RepositoryIdentity }
  /** GitHub names it otherwise now: renamed, transferred, or `owner/repo` followed elsewhere. */
  | { kind: 'moved' }
  | { kind: 'archived' }

/**
 * The repository `GET repos/owner/repo` answered with, checked against `requested`: the same name
 * (GitHub's names ignore case), a numeric id, and its archived flag. Null when it isn't an answer.
 */
export function identityAnswer(json: string, requested: string): IdentityAnswer | null {
  const value = parsed(json)
  if (!isPlainObject(value)) return null
  const { id, full_name: name, archived } = value
  if (!positive(id) || !safeRepository(name) || typeof archived !== 'boolean') return null
  if (name.toLowerCase() !== requested.toLowerCase()) return { kind: 'moved' }
  if (archived) return { kind: 'archived' }
  return { kind: 'repository', identity: { id, repository: name } }
}
