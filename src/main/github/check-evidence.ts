import type { ChecksVerdict } from '../../shared/github-attention-api'

/** One check on a commit, as read: what its run concluded or its status says. */
export type CheckState = 'passed' | 'failed' | 'cancelled' | 'running' | 'skipped' | 'unknown'

/**
 * A finished check run's conclusion. ACTION_REQUIRED waits on someone (an approval, a setup), so it
 * is neither a failure nor a pass; anything this app doesn't know is unknown too.
 */
const RUN_CONCLUSIONS: Readonly<Record<string, CheckState>> = {
  SUCCESS: 'passed',
  FAILURE: 'failed',
  TIMED_OUT: 'failed',
  STARTUP_FAILURE: 'failed',
  CANCELLED: 'cancelled',
  NEUTRAL: 'skipped',
  SKIPPED: 'skipped',
  STALE: 'skipped'
}

const STATUS_STATES: Readonly<Record<string, CheckState>> = {
  SUCCESS: 'passed',
  FAILURE: 'failed',
  ERROR: 'failed',
  PENDING: 'running',
  EXPECTED: 'running'
}

/** A check run: still running until it finishes, then by its conclusion. */
export const runState = (conclusion: unknown, finished: boolean): CheckState =>
  !finished
    ? 'running'
    : typeof conclusion === 'string'
      ? (RUN_CONCLUSIONS[conclusion] ?? 'unknown')
      : 'unknown'

/** A commit status by its state. */
export const statusState = (state: unknown): CheckState =>
  typeof state === 'string' ? (STATUS_STATES[state] ?? 'unknown') : 'unknown'

/** The states GitHub's check rollup has. */
export const ROLLUP_STATES: ReadonlySet<string> = new Set([
  'SUCCESS',
  'FAILURE',
  'ERROR',
  'PENDING',
  'EXPECTED'
])

/**
 * A commit's checks judged on the rollup GitHub keeps for it now and the checks read of it
 * (`complete` when every one was read), never on earlier runs:
 * - failing only when a check read failed;
 * - cancelled only when the rollup fails, every check was read, and each that didn't pass was
 *   cancelled (one skipped beside them is not a cancellation);
 * - running while the rollup waits or a check read runs;
 * - passing only when the rollup succeeds, every check was read, one passed and none says otherwise;
 * - skipped only when the rollup succeeds and every check, all read, was skipped or neutral;
 * - unknown for the rest: a failure no check read names, partial or contradictory evidence.
 */
export function checksVerdict(
  rollup: string,
  checks: readonly CheckState[],
  complete: boolean
): ChecksVerdict {
  const has = (state: CheckState): boolean => checks.includes(state)
  const notPassed = checks.filter((state) => state !== 'passed')
  if (has('failed')) return 'failing'
  if (rollup === 'FAILURE' || rollup === 'ERROR')
    return complete && notPassed.length > 0 && notPassed.every((state) => state === 'cancelled')
      ? 'cancelled'
      : 'unknown'
  if (rollup === 'PENDING' || rollup === 'EXPECTED' || has('running')) return 'running'
  if (rollup !== 'SUCCESS' || has('cancelled') || has('unknown')) return 'unknown'
  // Checks past those read may be anything: success is only taken on all of them.
  if (!complete || checks.length === 0) return 'unknown'
  return has('passed') ? 'passing' : 'skipped'
}

/**
 * Whether a complete failing pull-request rollup is explained solely by cancelled check(s) beside
 * passing or skipped checks, with no failed, running or unknown checks.
 */
export function cancelledPullRequestChecks(
  rollup: string,
  checks: readonly CheckState[],
  complete: boolean
): boolean {
  return (
    complete &&
    (rollup === 'FAILURE' || rollup === 'ERROR') &&
    checks.includes('cancelled') &&
    checks.every((state) => state === 'passed' || state === 'skipped' || state === 'cancelled')
  )
}
