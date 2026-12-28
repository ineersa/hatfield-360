import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isPathInside } from '../files/path-containment'
import { app, type WebContents } from 'electron'
import type {
  AgentNotification,
  AgentSession,
  AgentSnapshot,
  AgentProfile,
  SandboxKey,
  AgentProvider
} from '../../shared/agent-api'
import { worktreeStore } from '../git/worktree-store'
import { linkedWorktrees } from '../../shared/project-repositories'
import { workspaceStore } from '../workspace/workspace-store'
import { UnsupportedAgentShell } from '../terminal/agent-shell-command'
import { isManagedHatfieldWorker } from '../terminal/terminal-shutdown'
import { LaunchRefused } from '../terminal/launch-refused'
import { terminalSessions } from '../terminal/terminal-sessions'
import {
  allocatePhpRuntimeScope,
  releasePhpRuntimeScope,
  type PhpRuntimeScope
} from '../terminal/php-runtime-scope'
import { AgentNotificationPolicy } from './agent-notifications'
import { agentStatusServer } from './status-server'
import { agentMailServer } from '../agent-mail/agent-mail-server'
import { CHANNEL_WARNING_OPTION, claudeChannelArgs } from '../agent-mail/agent-channel-launch'
import { providerDataDir } from './provider-data-dir'

const records = new Map<
  string,
  { owner: WebContents; session: AgentSession; observedCwd: string | null; manual: boolean }
>()
const trackedOwners = new WeakSet<WebContents>()
const manualHistory = new WeakMap<WebContents, string[]>()
type TrackedLaunch = {
  owner: WebContents
  session: AgentSession
  policy: AgentNotificationPolicy
  manual?: true
  resumeBaseline?: boolean
  expectedSessionId?: string
  restoreError?: string
}
const launches = new Map<string, TrackedLaunch>()
let revision = 0
/** Each session's latest peer name, so its mailbox stays reachable after it closes. */
const mailboxNames = new Map<string, string>()

export function agentSnapshot(owner: WebContents): AgentSnapshot {
  const launchOf = new Map([...launches].map(([launchId, { session }]) => [session.id, launchId]))
  return {
    revision,
    sessions: [...records.values()]
      .filter((record) => record.owner === owner)
      .map(({ session }) => {
        const launchId = session.process === 'running' ? launchOf.get(session.id) : undefined
        const peer = launchId ? agentMailServer.peer(launchId) : null
        if (peer) mailboxNames.set(session.id, peer.name)
        const mailbox = mailboxNames.get(session.id)
        return {
          ...session,
          ...(launchId && agentMailServer.stopped(launchId)
            ? { activity: 'idle' as const, tool: null }
            : {}),
          peer,
          ...(mailbox === undefined ? {} : { mailbox })
        }
      })
  }
}

/** The window and terminal a launch runs in. */
export function launchPane(
  launchId: string
): { owner: WebContents; terminalId: string; provider: AgentProvider } | undefined {
  const launch = launches.get(launchId)
  return (
    launch && {
      owner: launch.owner,
      terminalId: launch.session.terminalId,
      provider: launch.session.provider
    }
  )
}

export function resumeDirectory(session: AgentSession): string | null {
  const record = records.get(session.id)
  if (!record) return null
  return record.manual ? record.observedCwd : session.cwd
}

function recordSession(owner: WebContents, session: AgentSession, observedCwd?: string | null) {
  if (!trackedOwners.has(owner)) {
    trackedOwners.add(owner)
    owner.once('destroyed', () => {
      for (const [id, record] of records) if (record.owner === owner) records.delete(id)
    })
  }
  records.set(session.id, {
    owner,
    session,
    observedCwd: observedCwd ?? null,
    manual: observedCwd !== undefined
  })
}

function newSession(
  terminalId: string,
  provider: AgentProvider,
  cwd: string,
  project: string | null
): AgentSession {
  return {
    id: randomUUID(),
    terminalId,
    provider,
    providerSessionId: null,
    title: null,
    project,
    worktree: project !== null && project !== cwd ? cwd : null,
    cwd,
    process: 'running',
    activity: 'unknown',
    runningChildren: null,
    runningScripts: null,
    tool: null,
    wait: null,
    outcome: null,
    schedules: null,
    trigger: null,
    peer: null,
    updatedAt: Date.now()
  }
}

async function placementRoots() {
  const folders = (await workspaceStore.view()).folders.filter(
    (folder) => folder.kind === 'project' && !folder.missing
  )
  const projects = new Set(folders.map(({ path }) => path))
  const candidates: { path: string; project: string; worktree: string | null }[] = folders.map(
    ({ path }) => ({ path, project: path, worktree: null })
  )
  for (const entry of worktreeStore.view()) {
    if (!projects.has(entry.folder)) continue
    for (const tree of linkedWorktrees(entry)) {
      if (!tree.prunable)
        candidates.push({ path: tree.path, project: entry.folder, worktree: tree.path })
    }
  }
  const canonical = await Promise.all(
    candidates.map(async ({ path, project, worktree }) => {
      const root = await realpath(path).catch(() => null)
      return { root, project, worktree }
    })
  )
  return canonical.toSorted((a, b) => (b.root?.length ?? 0) - (a.root?.length ?? 0))
}

export function trackAgentSessions(
  publish: (owner: WebContents) => void,
  notify: (
    owner: WebContents,
    notice: Omit<AgentNotification, 'ownerWindowFocusedAndVisible'>
  ) => void
) {
  const changed = (owner: WebContents) => {
    revision++
    if (!owner.isDestroyed()) publish(owner)
  }
  agentMailServer.onPeersChanged(() => {
    revision++
    for (const owner of new Set([...records.values()].map((record) => record.owner)))
      if (!owner.isDestroyed()) publish(owner)
  })
  let refreshPending = false
  let refreshing = false
  const refreshPlacements = async () => {
    refreshPending = true
    if (refreshing) return
    refreshing = true
    try {
      while (refreshPending) {
        refreshPending = false
        const observed = [...records.values()].filter((record) => record.observedCwd !== null)
        if (!observed.length) continue
        const roots = await placementRoots().catch(() => null)
        if (!roots || refreshPending) continue
        const owners = new Set<WebContents>()
        for (const { owner, session, observedCwd } of observed) {
          if (observedCwd === null || !records.has(session.id)) continue
          const match = roots.find(({ root }) => root !== null && isPathInside(observedCwd, root))
          const project = match?.project ?? null
          const worktree = match?.worktree ?? null
          if (session.project === project && session.worktree === worktree) continue
          Object.assign(session, { project, worktree })
          owners.add(owner)
        }
        for (const owner of owners) changed(owner)
      }
    } finally {
      refreshing = false
    }
  }
  worktreeStore.onChange(() => void refreshPlacements())
  workspaceStore.onChange(() => void refreshPlacements())
  terminalSessions.onPaneClosed((owner, terminalId) => {
    const removed = new Set<string>()
    for (const [id, record] of records) {
      if (record.owner !== owner || record.session.terminalId !== terminalId) continue
      records.delete(id)
      removed.add(id)
    }
    if (!removed.size) return
    const history = manualHistory.get(owner)
    if (history)
      manualHistory.set(
        owner,
        history.filter((id) => !removed.has(id))
      )
    changed(owner)
  })
  agentStatusServer.subscribe((change) => {
    if (change.kind === 'manual-registered') {
      const placement = terminalSessions.manualPlacement(change.terminalId)
      if (!placement) return
      const { owner } = placement
      const session = newSession(
        change.terminalId,
        change.provider,
        change.cwd ?? placement.cwd,
        change.cwd === null ? placement.project : null
      )
      launches.set(change.launchId, {
        owner,
        session,
        policy: new AgentNotificationPolicy(),
        manual: true
      })
      recordSession(owner, session, change.cwd)
      changed(owner)
      if (change.cwd !== null) void refreshPlacements()
      return
    }
    if (change.kind === 'manual-ended') {
      const launch = launches.get(change.launchId)
      launches.delete(change.launchId)
      if (!launch || !records.has(launch.session.id)) return
      const { owner, session } = launch
      if (change.exited) {
        records.delete(session.id)
        changed(owner)
        return
      }
      Object.assign(session, {
        process: 'unknown',
        activity: 'unknown',
        runningChildren: null,
        runningScripts: null,
        tool: null,
        wait: null,
        schedules: null,
        updatedAt: Date.now()
      })
      const history = manualHistory.get(owner) ?? []
      history.push(session.id)
      if (history.length > 32) {
        const oldest = history.shift()
        if (oldest) records.delete(oldest)
      }
      manualHistory.set(owner, history)
      changed(owner)
      return
    }
    if (change.kind !== 'event' && change.kind !== 'revoked') return
    const launch = launches.get(change.launchId)
    if (!launch) return
    const { owner, session, policy } = launch
    if (change.kind === 'revoked') {
      if (launch.manual) return
      launches.delete(change.launchId)
    }
    const reported = agentStatusServer
      .snapshot()
      .find((entry) => entry.launchId === change.launchId)?.session
    const trusted = reported?.provider === session.provider ? reported : undefined
    if (change.kind === 'event') {
      if (launch.expectedSessionId && change.event.kind === 'session.snapshot' && reported) {
        if (!trusted || trusted.id !== launch.expectedSessionId) {
          launch.restoreError = `Expected conversation ${launch.expectedSessionId}, but the agent reported ${reported.id}.`
          launches.delete(change.launchId)
          void terminalSessions.kill(owner, session.terminalId)
          return
        }
        delete launch.expectedSessionId
      }
      if (trusted && !owner.isDestroyed()) {
        if (session.initiallyMuted && session.providerSessionId === null) {
          session.providerSessionId = trusted.id
          recordSession(owner, session)
          changed(owner)
        }
        const messages = policy.accept(change.event, trusted)
        const baseline = launch.resumeBaseline
        if (change.event.kind === 'session.snapshot') launch.resumeBaseline = false
        for (const message of baseline ? [] : messages) {
          notify(owner, {
            provider: session.provider,
            terminalId: session.terminalId,
            providerSessionId: trusted.id,
            title: trusted.title,
            message
          })
        }
      }
      if (change.event.kind === 'notification') return
    }
    if (trusted) {
      session.providerSessionId = trusted.id
      session.title = trusted.title ?? (session.sandbox ? `[sandbox ${session.sandbox}]` : null)
    }
    const live = trusted?.telemetry
    const status = live?.turn?.status
    session.runningChildren = live?.activeSubagents ?? null
    session.runningScripts = live?.backgroundScripts ?? null
    session.schedules =
      live?.schedules?.map(({ label, recurring, nextRunAt }) => ({
        label,
        recurring,
        nextRunAt
      })) ?? null
    // An unknown child count can't settle a completed turn, so a working session stays working until it's known.
    const unsettled =
      status === 'completed' && live?.activeSubagents === null && session.activity === 'working'
    session.activity =
      status === 'working' || (live?.activeSubagents ?? 0) > 0 || unsettled
        ? 'working'
        : (status === 'completed' && live?.activeSubagents === 0) ||
            status === 'failed' ||
            status === 'cancelled' ||
            // A session that has reported but not yet run a turn is waiting for its first prompt.
            (!status && Boolean(live))
          ? 'idle'
          : 'unknown'
    session.tool = status === 'working' ? (live?.tool ?? null) : null
    session.wait = live?.attention?.reason ?? null
    if (live) {
      session.outcome = status && status !== 'working' ? status : null
      session.trigger = live.turn ? (live.turn.trigger ?? 'user') : null
    }
    session.updatedAt = Date.now()
    if (records.has(session.id)) changed(owner)
  })
  return async (
    owner: WebContents,
    provider: AgentProvider,
    profile: AgentProfile,
    project: string | null,
    request: {
      cwd: string
      cols: number
      rows: number
      sandbox?: SandboxKey
      /** Throws LaunchRefused when the launch may no longer start; asked just before its program does. */
      assertWanted?: () => void
    },
    expectedSessionId?: string,
    /** Called with the launch ID as soon as the launch is registered, before its program starts; may answer options to add. */
    registered?: (launchId: string) => readonly string[] | void,
    /** Arguments that must end the command, after the channel's. */
    last: readonly string[] = [],
    initiallyMuted = false,
    /** The explicit worker launch path: only managed worker panes get verified graceful shutdown. */
    managedWorker = false
  ) => {
    if (process.platform === 'win32' && /\.(cmd|bat|ps1)[. ]*$/i.test(profile.executable)) {
      throw new Error(
        'Windows agent profiles require a native .exe. In Settings, choose node.exe with the script path in its arguments instead of a command or PowerShell shim.'
      )
    }
    const terminalId = randomUUID()
    const endpoint = await agentStatusServer.start().catch(() => undefined)
    if (request.sandbox && !endpoint)
      throw new Error('Cannot start the sandbox because agent status is unavailable.')
    // Only ordinary agents participate in mail and transcript discovery.
    const dataDir = request.sandbox ? undefined : providerDataDir(provider, profile, request.cwd)
    const credential = endpoint
      ? agentStatusServer.registerLaunch(
          {
            terminalId,
            cwd: request.cwd,
            ...(dataDir === undefined ? {} : { dataDir }),
            ...(request.sandbox ? {} : { agent: { provider, project } })
          },
          request.sandbox ? provider : undefined
        )
      : undefined
    // Agent mail authenticates with the launch credentials; Claude reaches it through the `h360` channel.
    const mailEndpoint = credential && !request.sandbox ? await agentMailServer.start() : undefined
    const channel = mailEndpoint !== undefined && provider === 'claude'
    const session = newSession(terminalId, provider, request.cwd, project)
    if (request.sandbox) {
      session.sandbox = request.sandbox.name
      session.sandboxRoot = request.sandbox.root
      session.title = `[sandbox ${request.sandbox.name}]`
    }
    if (initiallyMuted) session.initiallyMuted = true
    const policy = new AgentNotificationPolicy()
    const tracked: TrackedLaunch = {
      owner,
      session,
      policy,
      resumeBaseline: expectedSessionId !== undefined,
      ...(expectedSessionId === undefined ? {} : { expectedSessionId })
    }
    let added: readonly string[] = []
    if (credential) {
      launches.set(credential.launchId, tracked)
      added = registered?.(credential.launchId) ?? []
    }
    const release = (reason?: string, error?: string) => {
      if (!credential) return
      launches.delete(credential.launchId)
      agentStatusServer.markExited(credential.launchId, reason, error)
      agentStatusServer.revokeLaunch(credential.launchId)
    }
    const managedHatfieldWorker = isManagedHatfieldWorker(
      provider,
      managedWorker,
      request.sandbox !== undefined,
      process.platform
    )
    let runtimeScope: PhpRuntimeScope | undefined
    if (managedHatfieldWorker) {
      try {
        runtimeScope = await allocatePhpRuntimeScope(app.getPath('temp'))
      } catch (error) {
        release(
          'launch failed',
          error instanceof Error ? error.message : 'Could not allocate a PHP runtime scope.'
        )
        throw error
      }
    }
    const scope = runtimeScope
    let spawned = false
    try {
      const terminal = await terminalSessions.spawn(owner, request, {
        id: terminalId,
        project,
        managedHatfieldWorker,
        ...(scope === undefined
          ? {}
          : {
              phpIniScanDir: scope.iniDir,
              onTreeExit: async (tree) => {
                if (tree === 'exited')
                  await releasePhpRuntimeScope(scope, { verified: 'tree-exited' })
              }
            }),
        ...profile,
        args: [...profile.args, ...added, ...(channel ? claudeChannelArgs() : []), ...last],
        ...(channel ? { confirm: CHANNEL_WARNING_OPTION } : {}),
        env: {
          ...profile.env,
          ...(credential
            ? {
                H360_STATUS_ENDPOINT: credential.endpoint,
                H360_STATUS_TOKEN: credential.token,
                H360_STATUS_LAUNCH_ID: credential.launchId
              }
            : {}),
          ...(mailEndpoint ? { H360_MAIL_ENDPOINT: mailEndpoint } : {})
        },
        onClosing: () => policy.beginClosing(),
        onExit: (exitCode, signal) => {
          release(
            signal !== undefined && signal > 0 ? `signal ${signal}` : `exit code ${exitCode}`,
            tracked.restoreError
          )
          session.process = 'exited'
          if (records.delete(session.id)) changed(owner)
          return tracked.restoreError
        }
      })
      spawned = true
      if (session.process !== 'exited') {
        recordSession(owner, session)
        changed(owner)
      }
      return terminal
    } catch (error) {
      if (scope && !spawned)
        await releasePhpRuntimeScope(scope, { verified: 'not-spawned' }).catch((releaseError) => {
          console.error('Releasing the unused PHP runtime scope failed:', releaseError)
        })
      release('launch failed', error instanceof Error ? error.message : undefined)
      if (error instanceof UnsupportedAgentShell || error instanceof LaunchRefused) throw error
      throw new Error('Could not start the agent. Check the agent executable in Settings.', {
        cause: error
      })
    }
  }
}
