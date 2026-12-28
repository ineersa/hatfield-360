import type { AgentProvider } from '../../shared/agent-api'

/** How long a generic shell and its jobs get to exit after SIGHUP before they are killed. */
const KILL_GRACE_MS = 1500
/** Longer than the Hatfield TUI's 7s controller stop budget, so it can finish its own cleanup. */
const HATFIELD_SHUTDOWN_BUDGET_MS = 10_000

export type TerminationMode = 'generic' | 'managed-hatfield'
export type TreeExit = 'exited' | 'unknown'
export type IdentityState = 'alive' | 'exited' | 'unknown'
export type ProcessIdentity = { pid: number; startTicks: string }

/** App-launched Hatfield workers on Linux only: existing identity pinning is /proc-based. */
export function isManagedHatfieldWorker(
  provider: AgentProvider,
  managedWorker: boolean,
  sandboxed: boolean,
  platform: NodeJS.Platform
): boolean {
  return platform === 'linux' && managedWorker && !sandboxed && provider === 'hatfield'
}

export const terminationBudgetMs = (mode: TerminationMode): number =>
  mode === 'managed-hatfield' ? HATFIELD_SHUTDOWN_BUDGET_MS : KILL_GRACE_MS

export type TerminationStep =
  | { kind: 'resume' }
  | { kind: 'kill-pty'; signal: NodeJS.Signals | undefined }
  | { kind: 'signal'; pid: number; signal: NodeJS.Signals }

type Targets = {
  mode: TerminationMode
  rootPid: number
  jobs: readonly number[]
  /** Pids verified alive for this terminal now. */
  alive: ReadonlySet<number>
}

export function initialSteps({ mode, rootPid, jobs, alive }: Targets): TerminationStep[] {
  const steps: TerminationStep[] = [{ kind: 'resume' }]
  if (mode === 'managed-hatfield') {
    if (alive.has(rootPid)) steps.push({ kind: 'signal', pid: rootPid, signal: 'SIGTERM' })
    return steps
  }
  steps.push({ kind: 'kill-pty', signal: 'SIGHUP' })
  for (const pid of jobs) steps.push({ kind: 'signal', pid, signal: 'SIGHUP' })
  return steps
}

export function escalationSteps({
  mode,
  rootPid,
  jobs,
  alive,
  rootExited,
  unix
}: Targets & { rootExited: boolean; unix: boolean }): TerminationStep[] {
  if (mode === 'managed-hatfield') {
    if (rootExited && alive.size === 0) return []
    return [...new Set([rootPid, ...jobs])]
      .filter((pid) => alive.has(pid))
      .map((pid): TerminationStep => ({ kind: 'signal', pid, signal: 'SIGKILL' }))
  }
  const steps: TerminationStep[] = jobs
    .filter((pid) => alive.has(pid))
    .map((pid) => ({ kind: 'signal', pid, signal: 'SIGKILL' }))
  if (rootExited) return steps
  if (unix) steps.push({ kind: 'signal', pid: -rootPid, signal: 'SIGKILL' })
  steps.push({ kind: 'kill-pty', signal: unix ? 'SIGKILL' : undefined })
  return steps
}

export const identityKey = ({ pid, startTicks }: ProcessIdentity): string => `${pid}:${startTicks}`

/** A root not verified exited still needs the existing hangup so the terminal is released. */
export const needsGenericRootHangup = (state: IdentityState): boolean => state !== 'exited'

export type ManagedTree = {
  identities: readonly ProcessIdentity[]
  /** Once any scan or observation was incomplete, the tree can never be certified exited. */
  incomplete: boolean
}

export const rootTree = (root: ProcessIdentity): ManagedTree => ({
  identities: [root],
  incomplete: false
})

/** Merges a complete scan; undefined means the scan could not cover the tree. */
export function addIdentities(
  tree: ManagedTree,
  scanned: readonly ProcessIdentity[] | undefined
): ManagedTree {
  if (scanned === undefined) return tree.incomplete ? tree : { ...tree, incomplete: true }
  const known = new Set(tree.identities.map(identityKey))
  const added = scanned.filter((identity) => !known.has(identityKey(identity)))
  return added.length === 0 ? tree : { ...tree, identities: [...tree.identities, ...added] }
}

export type TreeEvidence = {
  tree: ManagedTree
  alive: readonly ProcessIdentity[]
  exited: boolean
}

export function treeEvidence(
  tree: ManagedTree,
  states: ReadonlyMap<string, IdentityState>
): TreeEvidence {
  let incomplete = tree.incomplete
  const alive: ProcessIdentity[] = []
  for (const identity of tree.identities) {
    const state = states.get(identityKey(identity))
    if (state === 'alive') alive.push(identity)
    else if (state !== 'exited') incomplete = true
  }
  return {
    tree: incomplete === tree.incomplete ? tree : { ...tree, incomplete },
    alive,
    exited: !incomplete && alive.length === 0
  }
}
