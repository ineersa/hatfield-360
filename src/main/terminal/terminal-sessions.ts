import { app, type WebContents } from 'electron'
import { unpackedPath } from '../asar-unpacked-path'
import { randomUUID } from 'node:crypto'
import { chmod, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type IPty, spawn } from 'node-pty'
import {
  TERMINAL_CHANNELS,
  type TerminalExit,
  type TerminalSession
} from '../../shared/terminal-api'
import { agentStatusServer } from '../agent-status/status-server'
import {
  closePinned,
  observePinned,
  pinDescendants,
  pinProcess,
  type PinnedProcess
} from '../agent-status/linux-process-identity'
import { agentShellCommand } from './agent-shell-command'
import { defaultShell } from './default-shell'
import { descendantPids, isProcessAlive } from './process-tree'
import { StartupConfirmation } from './startup-confirmation'
import { terminalEnvironment } from './terminal-environment'
import {
  addIdentities,
  escalationSteps,
  identityKey,
  initialSteps,
  needsGenericRootHangup,
  rootTree,
  terminationBudgetMs,
  treeEvidence,
  type IdentityState,
  type ManagedTree,
  type ProcessIdentity,
  type TerminationMode,
  type TerminationStep,
  type TreeEvidence,
  type TreeExit
} from './terminal-shutdown'

/** Output is sent in batches: a busy program writes thousands of small chunks a second. */
const OUTPUT_FLUSH_MS = 5
const OUTPUT_FLUSH_BYTES = 256 * 1024
const EXIT_POLL_MS = 50
/** How often a managed worker's tree is rescanned for late descendants. */
const TREE_SCAN_MS = 250
/** Bounded wait to observe forced-exit results after SIGKILL. */
const ESCALATION_SETTLE_MS = 1500
/**
 * Flow control: output the page hasn't drawn yet. Past the high mark the pty stops being read (the
 * program blocks on its writes) until xterm catches up to the low mark; without it a flood
 * outruns xterm, which drops data once its buffer passes 50 MB.
 */
const UNACKED_HIGH_BYTES = 2 * 1024 * 1024
const UNACKED_LOW_BYTES = 512 * 1024

/** How long after a startup prompt is drawn before it is answered. */
const CONFIRM_DELAY_MS = 300

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Session = {
  id: string
  bootstrapToken?: string
  pty: IPty
  owner: WebContents
  cwd: string
  project: string | null
  mode: TerminationMode
  onTreeExit: ((tree: TreeExit) => void | Promise<void>) | undefined
  treeExitReported: boolean
  rootPin: Promise<PinnedProcess | undefined> | undefined
  output: string[]
  outputBytes: number
  flushTimer: NodeJS.Timeout | null
  unacked: number
  paused: boolean
  /** Set once the page it was started for is gone: nothing more is sent for it. */
  detached: boolean
  exited: Promise<void>
  ending: Promise<void> | null
  onClosing: (() => void) | undefined
}

/** Packaged macOS builds can lose node-pty's spawn-helper exec bit, which breaks every spawn. */
async function ensureSpawnHelperExecutable(): Promise<void> {
  if (process.platform !== 'darwin') return
  const packageRoot = dirname(dirname(require.resolve('node-pty/lib/unixTerminal.js')))
  const helper = unpackedPath(
    join(packageRoot, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
  )
  try {
    const { mode } = await stat(helper)
    if ((mode & 0o111) === 0) await chmod(helper, mode | 0o755)
  } catch (error) {
    console.warn('Checking the node-pty spawn helper failed:', error)
  }
}

/** Shells in ptys, each owned by the window that started it and ended with it. */
class TerminalSessions {
  private readonly paneClosedListeners = new Set<(owner: WebContents, id: string) => void>()

  onPaneClosed(listener: (owner: WebContents, id: string) => void): void {
    this.paneClosedListeners.add(listener)
  }

  private readonly sessions = new Map<string, Session>()
  private readonly trackedOwners = new WeakSet<WebContents>()
  /** Endings still waiting on lingering jobs; kept after their shell leaves `sessions`. */
  private readonly endings = new Set<Promise<void>>()
  private helperChecked: Promise<void> | null = null

  directory(owner: WebContents, id: string) {
    const session = this.owned(owner, id)
    return session ? { cwd: session.cwd, project: session.project } : null
  }

  manualPlacement(id: string) {
    const session = this.sessions.get(id)
    if (
      session?.bootstrapToken &&
      !session.ending &&
      !session.detached &&
      !session.owner.isDestroyed()
    )
      return { owner: session.owner, cwd: session.cwd, project: session.project }
    return undefined
  }

  async spawn(
    owner: WebContents,
    request: { cwd: string; cols: number; rows: number; assertWanted?: () => void },
    /** A program to run through the user's shell instead of the shell itself: an agent or hunk. */
    command?: {
      id: string
      project: string | null
      executable: string
      args: string[]
      env: Record<string, string>
      onClosing?: () => void
      onExit?: (exitCode: number, signal: number | undefined) => string | undefined
      /** A startup prompt option the app chose for this launch: answered with Enter once it is drawn. */
      confirm?: string
      /** Explicit managed Hatfield worker launch: only these get verified graceful termination. */
      managedHatfieldWorker?: boolean
      /** Called once with verified process-tree exit evidence for a managed worker. */
      onTreeExit?: (tree: TreeExit) => void | Promise<void>
      /** Appended to PHP_INI_SCAN_DIR only for this program's exec. */
      phpIniScanDir?: string
    }
  ): Promise<TerminalSession> {
    this.helperChecked ??= ensureSpawnHelperExecutable()
    await this.helperChecked
    const env = terminalEnvironment(process.env, {
      platform: process.platform,
      appVersion: app.getVersion()
    })
    const shell = command
      ? agentShellCommand(
          command,
          request.cwd,
          defaultShell(process.env, process.platform),
          command.phpIniScanDir === undefined ? {} : { phpIniScanDir: command.phpIniScanDir }
        )
      : defaultShell(process.env, process.platform)
    const id = command?.id ?? randomUUID()
    const bootstrap = command
      ? undefined
      : await agentStatusServer
          .prepareBootstrap({ terminalId: id, cwd: request.cwd })
          .catch(() => undefined)
    const closeBootstrap = () => {
      if (bootstrap) agentStatusServer.closeBootstrap(bootstrap.token)
    }
    const pty = (() => {
      try {
        if (owner.isDestroyed()) throw new Error('The terminal window has closed.')
        request.assertWanted?.()
        return spawn(shell.file, shell.args, {
          name: 'xterm-256color',
          cols: request.cols,
          rows: request.rows,
          cwd: request.cwd,
          env: {
            ...env,
            ...command?.env,
            ...(bootstrap
              ? {
                  H360_STATUS_ENDPOINT: bootstrap.endpoint,
                  H360_STATUS_BOOTSTRAP_TOKEN: bootstrap.token
                }
              : {})
          },
          ...(process.platform === 'win32' ? { useConptyDll: true } : {})
        })
      } catch (error) {
        closeBootstrap()
        throw error
      }
    })()
    const managedHatfieldWorker = command?.managedHatfieldWorker === true
    const rootPin = managedHatfieldWorker ? pinProcess(pty.pid).catch(() => undefined) : undefined
    const session: Session = {
      id,
      ...(bootstrap ? { bootstrapToken: bootstrap.token } : {}),
      pty,
      owner,
      cwd: request.cwd,
      project: command?.project ?? null,
      mode: managedHatfieldWorker ? 'managed-hatfield' : 'generic',
      onTreeExit: managedHatfieldWorker ? command?.onTreeExit : undefined,
      treeExitReported: false,
      rootPin,
      output: [],
      outputBytes: 0,
      flushTimer: null,
      unacked: 0,
      paused: false,
      detached: false,
      exited: new Promise((resolve) => pty.onExit(() => resolve())),
      ending: null,
      onClosing: command?.onClosing
    }
    this.sessions.set(id, session)
    this.endWithOwner(owner)
    const confirmation = command?.confirm ? new StartupConfirmation(command.confirm) : undefined
    pty.onData((data) => {
      this.queueOutput(session, data)
      // Wait a moment after the option is drawn: the prompt takes input once it has rendered.
      if (confirmation?.feed(data))
        setTimeout(() => {
          if (this.sessions.get(id) === session) pty.write('\r')
        }, CONFIRM_DELAY_MS)
    })
    pty.onExit(({ exitCode, signal }) => {
      this.flushOutput(session)
      this.sessions.delete(id)
      if (session.mode === 'managed-hatfield' && !session.ending)
        this.beginNaturalManagedExit(session)
      closeBootstrap()
      const error = command?.onExit?.(exitCode, signal)
      const exit: TerminalExit = {
        id,
        exitCode,
        signal: signal ?? null,
        ...(error ? { error } : {})
      }
      if (!session.detached && !owner.isDestroyed()) owner.send(TERMINAL_CHANNELS.exit, exit)
    })
    if (bootstrap)
      await agentStatusServer.bindBootstrap(bootstrap.token, pty.pid).catch(closeBootstrap)
    return { id, pid: pty.pid, shell: shell.file }
  }

  write(owner: WebContents, id: string, data: string): void {
    try {
      this.owned(owner, id)?.pty.write(data)
    } catch {
      // The shell exited between the keypress and this call.
    }
  }

  resize(owner: WebContents, id: string, cols: number, rows: number): void {
    const session = this.owned(owner, id)
    if (!session) return
    try {
      session.pty.resize(cols, rows)
    } catch {
      // The shell exited between the renderer's fit and this call.
    }
  }

  /** The page has drawn `bytes` more of the session's output. */
  acknowledge(owner: WebContents, id: string, bytes: number): void {
    const session = this.owned(owner, id)
    if (!session) return
    session.unacked = Math.max(0, session.unacked - bytes)
    if (session.paused && session.unacked <= UNACKED_LOW_BYTES) {
      session.paused = false
      session.pty.resume()
    }
  }

  kill(owner: WebContents, id: string): Promise<void> {
    const session = this.owned(owner, id)
    for (const listener of this.paneClosedListeners) listener(owner, id)
    return session ? this.end(session) : Promise.resolve()
  }

  /**
   * Ends every shell and waits for endings already under way (a tab closed just before quitting
   * may still be waiting out a job's grace period), so no process outlives the app.
   */
  async killAll(): Promise<void> {
    for (const session of this.sessions.values()) void this.end(session)
    await Promise.all(this.endings)
  }

  private end(session: Session): Promise<void> {
    if (!session.ending) {
      session.onClosing?.()
      if (session.bootstrapToken) agentStatusServer.closeBootstrap(session.bootstrapToken)
      const ending = this.terminate(session)
        .then(async (tree) => {
          if (session.mode === 'managed-hatfield')
            await this.reportTreeExit(session, tree ?? 'unknown')
        })
        .catch(async (error: unknown) => {
          if (session.mode === 'managed-hatfield') await this.reportTreeExit(session, 'unknown')
          throw error
        })
        .finally(() => this.endings.delete(ending))
      this.endings.add(ending)
      session.ending = ending
    }
    return session.ending
  }

  /** Natural PTY exit is only verified through the root pinned at launch, never a fresh PID pin. */
  private beginNaturalManagedExit(session: Session): void {
    const ending = this.verifyNaturalManagedExit(session)
      .then((tree) => this.reportTreeExit(session, tree))
      .catch((error: unknown) => {
        console.error('Verifying terminal tree exit failed:', error)
        return this.reportTreeExit(session, 'unknown')
      })
      .finally(() => this.endings.delete(ending))
    this.endings.add(ending)
    void ending
  }

  private async verifyNaturalManagedExit(session: Session): Promise<TreeExit> {
    const root = await session.rootPin
    if (!root) return 'unknown'
    const pinned: PinnedProcess[] = [root]
    let tree = rootTree(identityOf(root))
    try {
      const scanned = await pinDescendants(root, pinned)
      if (!scanned) return 'unknown'
      pinned.push(...scanned)
      tree = addIdentities(tree, scanned.map(identityOf))
      const evidence = await this.observeManagedTree(tree, pinned)
      return evidence.exited ? 'exited' : 'unknown'
    } finally {
      await closePinned(pinned)
    }
  }

  private reportTreeExit(session: Session, tree: TreeExit): Promise<void> {
    if (session.treeExitReported) return Promise.resolve()
    session.treeExitReported = true
    try {
      return Promise.resolve(session.onTreeExit?.(tree)).catch((error: unknown) => {
        console.error('Reporting terminal tree exit failed:', error)
      })
    } catch (error) {
      console.error('Reporting terminal tree exit failed:', error)
      return Promise.resolve()
    }
  }

  private applyTerminationSteps(session: Session, steps: readonly TerminationStep[]): void {
    for (const step of steps) {
      if (step.kind === 'resume') {
        // A paused pty would block a program on its writes instead of letting it shut down.
        if (session.paused) {
          session.paused = false
          session.pty.resume()
        }
      } else if (step.kind === 'kill-pty') {
        try {
          session.pty.kill(step.signal)
        } catch {
          // Already gone.
        }
      } else {
        sendSignal(step.pid, step.signal)
      }
    }
  }

  private async terminate(session: Session): Promise<TreeExit | undefined> {
    if (session.mode === 'managed-hatfield') return this.terminateManaged(session)
    await this.terminateGeneric(session)
    return undefined
  }

  /**
   * SIGHUP to the shell and everything it started, like a closed terminal window, then SIGKILL
   * for whatever still runs after the grace period. Jobs run in their own process groups and can
   * outlive the shell, so they are found up front and waited for even once the shell is gone.
   */
  private async terminateGeneric(session: Session): Promise<void> {
    const unix = process.platform !== 'win32'
    const rootPid = session.pty.pid
    const jobs = unix ? await descendantPids(rootPid) : []
    const shell = { exited: false }
    void session.exited.then(() => (shell.exited = true))
    this.applyTerminationSteps(
      session,
      initialSteps({
        mode: 'generic',
        rootPid,
        jobs,
        alive: new Set(jobs.filter(isProcessAlive))
      })
    )
    const lingering = () => jobs.filter(isProcessAlive)
    const deadline = Date.now() + terminationBudgetMs('generic')
    while (Date.now() < deadline && (!shell.exited || lingering().length > 0)) {
      await delay(EXIT_POLL_MS)
    }
    this.applyTerminationSteps(
      session,
      escalationSteps({
        mode: 'generic',
        rootPid,
        jobs,
        alive: new Set(lingering()),
        rootExited: shell.exited,
        unix
      })
    )
  }

  private async terminateManaged(session: Session): Promise<TreeExit> {
    const rootPid = session.pty.pid
    const root = await session.rootPin
    if (!root) {
      // Identity could not be verified: keep the existing hangup path and fail closed.
      await this.terminateGeneric(session)
      return 'unknown'
    }
    const pinned: PinnedProcess[] = [root]
    let tree = rootTree(identityOf(root))
    try {
      const initialScan = await pinDescendants(root, pinned)
      if (initialScan) {
        pinned.push(...initialScan)
        tree = addIdentities(tree, initialScan.map(identityOf))
      } else tree = addIdentities(tree, undefined)
      const rootState = await observePinned(root)
      if (rootState === 'unknown') {
        // Identity became unverifiable: release via the existing hangup and fail closed.
        await this.terminateGeneric(session)
        return 'unknown'
      }
      this.applyTerminationSteps(
        session,
        initialSteps({
          mode: 'managed-hatfield',
          rootPid,
          jobs: [],
          alive: new Set(rootState === 'alive' ? [rootPid] : [])
        })
      )
      if (rootState !== 'alive') tree = addIdentities(tree, undefined)
      const scan = async (): Promise<void> => {
        const scanned = await pinDescendants(root, pinned)
        if (scanned) {
          pinned.push(...scanned)
          tree = addIdentities(tree, scanned.map(identityOf))
        } else tree = addIdentities(tree, undefined)
      }
      const observe = async (): Promise<TreeEvidence> => {
        const observed = await this.observeManagedTree(tree, pinned)
        tree = observed.tree
        return observed
      }
      const deadline = Date.now() + terminationBudgetMs('managed-hatfield')
      let lastScan = Date.now()
      let evidence = await observe()
      while (Date.now() < deadline) {
        if (evidence.exited || Date.now() - lastScan >= TREE_SCAN_MS) {
          await scan()
          lastScan = Date.now()
          evidence = await observe()
        }
        if (evidence.exited) return 'exited'
        await delay(EXIT_POLL_MS)
        evidence = await observe()
      }
      await scan()
      evidence = await observe()
      if (evidence.exited) return 'exited'
      const rootKey = identityKey(identityOf(root))
      this.applyTerminationSteps(
        session,
        this.managedEscalation(rootPid, rootKey, tree, evidence.alive)
      )
      const settleDeadline = Date.now() + ESCALATION_SETTLE_MS
      lastScan = Date.now()
      while (Date.now() < settleDeadline) {
        await delay(EXIT_POLL_MS)
        if (Date.now() - lastScan >= TREE_SCAN_MS) {
          await scan()
          lastScan = Date.now()
        }
        evidence = await observe()
        if (evidence.alive.length > 0)
          this.applyTerminationSteps(
            session,
            this.managedEscalation(rootPid, rootKey, tree, evidence.alive)
          )
        if (evidence.exited) {
          await scan()
          evidence = await observe()
          if (evidence.alive.length > 0)
            this.applyTerminationSteps(
              session,
              this.managedEscalation(rootPid, rootKey, tree, evidence.alive)
            )
          if (evidence.exited) return 'exited'
        }
      }
      if (needsGenericRootHangup(await observePinned(root))) await this.terminateGeneric(session)
      return 'unknown'
    } finally {
      await closePinned(pinned)
    }
  }

  private managedEscalation(
    rootPid: number,
    rootKey: string,
    tree: ManagedTree,
    alive: readonly ProcessIdentity[]
  ): TerminationStep[] {
    return escalationSteps({
      mode: 'managed-hatfield',
      rootPid,
      jobs: tree.identities.map((each) => each.pid),
      alive: new Set(alive.map((each) => each.pid)),
      rootExited: !alive.some((each) => identityKey(each) === rootKey),
      unix: true
    })
  }

  private async observeManagedTree(
    tree: ManagedTree,
    pinned: readonly PinnedProcess[]
  ): Promise<TreeEvidence> {
    const states = new Map<string, IdentityState>()
    for (const process of pinned) {
      states.set(identityKey(identityOf(process)), await observePinned(process))
    }
    return treeEvidence(tree, states)
  }

  private owned(owner: WebContents, id: string): Session | null {
    const session = this.sessions.get(id)
    if (!session) return null
    if (session.owner !== owner) throw new Error('This terminal belongs to another window.')
    return session
  }

  /**
   * A window's shells end with the page that started them: when the window closes, and when its
   * page reloads or crashes, since the new page knows nothing of them.
   */
  private endWithOwner(owner: WebContents): void {
    if (this.trackedOwners.has(owner)) return
    this.trackedOwners.add(owner)
    const endOwned = () => {
      for (const [id, session] of this.sessions) {
        if (session.owner !== owner) continue
        session.detached = true
        // Its pane is gone with the page: nothing it reported outlives it.
        for (const listener of this.paneClosedListeners) listener(owner, id)
        void this.end(session)
      }
    }
    owner.once('destroyed', endOwned)
    owner.on('render-process-gone', endOwned)
    owner.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) endOwned()
    })
  }

  private queueOutput(session: Session, data: string): void {
    session.output.push(data)
    session.outputBytes += data.length
    if (session.outputBytes >= OUTPUT_FLUSH_BYTES) {
      this.flushOutput(session)
      return
    }
    session.flushTimer ??= setTimeout(() => this.flushOutput(session), OUTPUT_FLUSH_MS)
  }

  private flushOutput(session: Session): void {
    if (session.flushTimer) clearTimeout(session.flushTimer)
    session.flushTimer = null
    if (session.output.length === 0) return
    const data = session.output.join('')
    session.output = []
    session.outputBytes = 0
    if (session.detached || session.owner.isDestroyed()) return
    session.owner.send(TERMINAL_CHANNELS.data, session.id, data)
    session.unacked += data.length
    if (!session.paused && !session.ending && session.unacked >= UNACKED_HIGH_BYTES) {
      session.paused = true
      session.pty.pause()
    }
  }
}

const identityOf = ({ pid, startTicks }: PinnedProcess): ProcessIdentity => ({
  pid,
  startTicks
})

function sendSignal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name)
  } catch {
    // Already gone.
  }
}

export const terminalSessions = new TerminalSessions()
