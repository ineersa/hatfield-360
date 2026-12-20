import { isPlainObject } from '../../shared/plain-object'
import type { GhRun } from '../git/review'

/** An error GitHub tied to one part of the answer: `path` leads to it from `data`. */
type AnswerError = { type: string | null; path: (string | number)[] }

export type GraphqlAnswer = { data: Record<string, unknown>; errors: AnswerError[] }

/** Error types and texts about the whole request or its sign-in, wherever GitHub puts them. */
const GLOBAL_TYPE = /RATE|LIMIT|SCOPE|AUTH|CREDENTIAL/i
const GLOBAL_MESSAGE = /rate limit|credentials/i

function answerError(value: unknown): AnswerError | null {
  if (!isPlainObject(value)) return null
  const { type, path, message } = value
  if (type !== undefined && typeof type !== 'string') return null
  if (type !== undefined && GLOBAL_TYPE.test(type)) return null
  if (typeof message === 'string' && GLOBAL_MESSAGE.test(message)) return null
  if (!Array.isArray(path) || path.length === 0) return null
  const steps: unknown[] = path
  const known = steps.filter(
    (step): step is string | number =>
      typeof step === 'string' ||
      (typeof step === 'number' && Number.isSafeInteger(step) && step >= 0)
  )
  return known.length === steps.length ? { type: type ?? null, path: known } : null
}

/**
 * What `gh api graphql` answered, when it can be trusted: whole, or in part with every error tied
 * to a part of it. Null for anything else (no answer in time, `gh` not started or failed, an HTTP
 * error, text in no known form, an error of the whole request), whatever else the output holds: it
 * then says nothing of any part.
 */
export function graphqlAnswer(run: GhRun): GraphqlAnswer | null {
  if (run.timedOut || (run.exitCode !== 0 && run.exitCode !== 1)) return null
  if (/\bHTTP \d{3}\b/.test(run.stderr)) return null
  let value: unknown
  try {
    value = JSON.parse(run.stdout)
  } catch {
    return null
  }
  if (!isPlainObject(value) || !isPlainObject(value['data'])) return null
  const raw: unknown = value['errors'] ?? []
  if (!Array.isArray(raw)) return null
  // gh exits with 1 for an answer with errors, and only then: anything else isn't what it read.
  if ((run.exitCode === 1) !== raw.length > 0) return null
  const errors: AnswerError[] = []
  for (const each of raw) {
    const error = answerError(each)
    if (error === null) return null
    errors.push(error)
  }
  return { data: value['data'], errors }
}
