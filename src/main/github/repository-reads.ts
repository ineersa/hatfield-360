import { homedir } from 'node:os'
import type { GitHubAccount } from '../../shared/github-attention-api'
import { isPlainObject } from '../../shared/plain-object'
import { runGh } from '../git/review'
import { healthTargets } from './attention-store'
import { safeRepository } from './github-text'
import { knownHost, knownLogin } from './pull-request-attention'
import {
  identityAnswer,
  type RepositoryIdentity,
  restGetArgs,
  restProblem,
  type RestProblem
} from './repository-rest'

/**
 * On-demand reads of one repository's history (Actions runs; releases next): who may be read for,
 * and how. Only repositories main reads health for qualify: those the account owns or pins, as gh
 * and GitHub confirm them now, never a path, ref or link the renderer names.
 */

/** Why a repository isn't read for: the same words for every read of its history. */
export type ReadRefusal = 'no-gh' | 'signed-out' | 'accounts-failed' | 'account' | 'not-tracked'

/** A repository main may read for the account, with the gh that confirmed it. */
export type RepositoryTarget = { gh: string; account: GitHubAccount; repository: string }

/** `{ account: { host, login }, repository: 'owner/repo' }` as the renderer sent it; null otherwise. */
export function targetRequest(
  value: unknown
): { account: GitHubAccount; repository: string } | null {
  if (!isPlainObject(value) || !isPlainObject(value['account'])) return null
  const { host, login } = value['account']
  const { repository } = value
  return typeof host === 'string' &&
    knownHost(host) &&
    typeof login === 'string' &&
    knownLogin(login) &&
    safeRepository(repository)
    ? { account: { host, login }, repository }
    : null
}

/**
 * The repository as a target now: the account one gh confirms, the repository one it reads health
 * for (owned or pinned, not archived as last listed; contributions never). Asks gh who is signed in.
 */
export async function repositoryTarget(
  account: GitHubAccount,
  repository: string
): Promise<RepositoryTarget | { refused: ReadRefusal }> {
  const targets = await healthTargets()
  if (targets.status === 'no-gh') return { refused: 'no-gh' }
  if (targets.status === 'signed-out') return { refused: 'signed-out' }
  if (targets.status === 'failed') return { refused: 'accounts-failed' }
  const confirmed = targets.accounts.find(
    (each) => each.account.host === account.host && each.account.login === account.login
  )
  if (confirmed === undefined) return { refused: 'account' }
  const name = confirmed.repositories.find(
    (each) => each.toLowerCase() === repository.toLowerCase()
  )
  if (name === undefined) return { refused: 'not-tracked' }
  return { gh: targets.gh, account: confirmed.account, repository: name }
}

/**
 * Null while the target is still one now, for the same gh, account and repository; else why not:
 * a refusal, or `changed` for another gh or name. Asks gh who is signed in.
 */
export async function stillTarget(
  target: RepositoryTarget
): Promise<ReadRefusal | 'changed' | null> {
  const now = await repositoryTarget(target.account, target.repository)
  if ('refused' in now) return now.refused
  return now.gh === target.gh && now.repository === target.repository ? null : 'changed'
}

/** One read-only GET of `path` on the target's host: its output, or why it failed. */
export async function restGet(
  target: RepositoryTarget,
  path: string
): Promise<{ json: string } | { problem: RestProblem }> {
  const args = restGetArgs(target.account.host, path)
  if (args === null) throw new Error('Not a read-only repository path.')
  const run = await runGh(target.gh, homedir(), args)
  if (run.timedOut || run.exitCode !== 0) return { problem: restProblem(run) }
  return { json: run.stdout }
}

/** The repository GitHub answers for under the target's name now: its id and the name it has. */
export async function readIdentity(
  target: RepositoryTarget
): Promise<
  | { identity: RepositoryIdentity }
  | { problem: RestProblem | 'moved' | 'unknown-form' }
  | { refused: 'archived' }
> {
  const read = await restGet(target, `repos/${target.repository}`)
  if ('problem' in read) return read
  const answer = identityAnswer(read.json, target.repository)
  if (answer === null) return { problem: 'unknown-form' }
  if (answer.kind === 'moved') return { problem: 'moved' }
  if (answer.kind === 'archived') return { refused: 'archived' }
  return { identity: answer.identity }
}
