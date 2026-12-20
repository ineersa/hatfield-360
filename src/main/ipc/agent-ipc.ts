import { conversationKey, type RecentCatalog } from '../../shared/recent-conversation'
import { findSavedConversation, listRecentCatalog } from '../workspace/recent-catalog'
import { BrowserWindow } from 'electron'
import {
  AGENT_CHANNELS,
  type AgentNotification,
  type AgentProfile,
  type AgentProvider,
  type SandboxKey,
  isAgentProvider
} from '../../shared/agent-api'
import { overridesConversation, workerLaunchArgs } from '../agent-mail/worker-launch-args'
import {
  answerWorkerClose,
  takeWorkerTicket,
  workerConversationReopened
} from '../agent-mail/worker-panes'
import { isPlainObject } from '../../shared/plain-object'
import type { PaneLayout, SavedAgent } from '../../shared/terminal-workspace-api'
import { agentSnapshot, trackAgentSessions } from '../agent-status/agent-sessions'
import { worktreeStore } from '../git/worktree-store'
import { sandboxRoots } from '../../shared/agent-sandboxes'
import { agentFolders } from '../../shared/project-repositories'
import { whileFeatureOn } from '../settings/feature-switch'
import { settingsStore } from '../settings/settings-store'
import { gridSize, isTerminalId } from '../terminal/terminal-request'
import { terminalSessions } from '../terminal/terminal-sessions'
import { workspaceStore } from '../workspace/workspace-store'
import { existingDirectory } from './terminal-ipc'
import { githubLaunch } from './github-launch-ipc'
import { worktreesListed } from './worktree-ipc'
import { handleTrusted } from './trusted-ipc'

async function recentCatalog(
  generation: unknown,
  provider?: AgentProvider,
  sessionId?: string
): Promise<RecentCatalog> {
  const workspace = await workspaceStore.view()
  if (generation !== workspace.terminalGeneration) throw new Error('The workspace has changed.')
  const catalog = await listRecentCatalog(workspace.folders, provider, sessionId)
  if (generation !== (await workspaceStore.view()).terminalGeneration)
    throw new Error('The workspace has changed.')
  return catalog
}

const isConversationId = (provider: AgentProvider, id: string): boolean =>
  provider === 'hatfield'
    ? /^\d+$/.test(id)
    : /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)

/** Check both fresh and saved sandbox selections against the current workspace, never just a path prefix. */
async function projectSandbox(
  selection: unknown,
  project: string | null,
  cwd: string
): Promise<SandboxKey> {
  if (cwd !== project) await worktreesListed()
  const trees = worktreeStore.view().find((entry) => entry.folder === project)
  const { folders } = await workspaceStore.view()
  if (
    !isPlainObject(selection) ||
    typeof selection.root !== 'string' ||
    typeof selection.name !== 'string' ||
    !project ||
    !folders.some((folder) => !folder.missing && folder.path === project) ||
    (cwd !== project && !agentFolders(trees).includes(cwd)) ||
    !sandboxRoots(project, cwd, trees).includes(selection.root)
  )
    throw new Error('Choose a sandbox for this project or repository.')
  return { root: selection.root, name: selection.name }
}

/** The provider's profile, for a launch that chooses the conversation, prompt and folder itself. */
async function conversationProfile(
  provider: AgentProvider,
  sandbox?: SandboxKey
): Promise<AgentProfile> {
  const profile = await settingsStore.agentProfile(provider, sandbox)
  if (overridesConversation(provider, profile))
    throw new Error(
      'Remove conversation, prompt or folder overrides from the agent profile in Settings.'
    )
  return profile
}

export function registerAgentIpc(): void {
  const launch = trackAgentSessions(
    (owner) => owner.send(AGENT_CHANNELS.changed, agentSnapshot(owner)),
    (owner, notice) => {
      const window = BrowserWindow.fromWebContents(owner)
      owner.send(AGENT_CHANNELS.notification, {
        ...notice,
        ownerWindowFocusedAndVisible: window?.isVisible() === true && window.isFocused()
      } satisfies AgentNotification)
    }
  )
  handleTrusted(AGENT_CHANNELS.get, (event) => agentSnapshot(event.sender))
  handleTrusted(AGENT_CHANNELS.recent, (_event, generation) => recentCatalog(generation))
  handleTrusted(AGENT_CHANNELS.workerClose, (event, ticket, closed) => {
    if (typeof ticket !== 'string' || typeof closed !== 'boolean')
      throw new Error('Invalid worker close answer.')
    answerWorkerClose(event.sender, ticket, closed)
  })
  handleTrusted(AGENT_CHANNELS.launch, async (event, value) => {
    if (!isPlainObject(value) || !isAgentProvider(value.provider) || !isPlainObject(value.target))
      throw new Error('Invalid agent launch request.')
    const size = gridSize(value.cols, value.rows)
    if (!size) throw new Error('Invalid agent terminal size.')
    const { target, provider, sandbox } = value
    if (sandbox !== undefined && ('worker' in target || 'restore' in target || 'recent' in target))
      throw new Error('A sandbox can only be selected for a new session.')
    if (typeof target.worker === 'string') {
      const ticket = takeWorkerTicket(event.sender, target.worker, provider)
      if (!ticket) throw new Error('This worker is no longer wanted.')
      const { request, settle } = ticket
      try {
        if (request.resume !== undefined && !isConversationId(provider, request.resume))
          throw new Error("The worker's conversation ID is unavailable.")
        const profile = await conversationProfile(provider)
        const added = workerLaunchArgs(provider, request)
        const terminal = await launch(
          event.sender,
          provider,
          { ...profile, args: [...profile.args, ...added.options] },
          request.folder.path,
          { ...size, cwd: await existingDirectory(request.folder.path) },
          request.resume,
          (launchId) => settle({ launchId }),
          added.last,
          true
        )
        settle({
          error: new Error("Agent status isn't available, so the worker can't be reached.")
        })
        return terminal
      } catch (error) {
        settle({ error: error instanceof Error ? error : new Error(String(error)) })
        throw error
      }
    }
    // A harness turned off fails here, before any of its history is read.
    await settingsStore.agentProfile(provider)
    const folders = (await workspaceStore.view()).folders.filter((folder) => !folder.missing)
    let cwd: string
    let project: string | null
    if (isPlainObject(target.restore) || isPlainObject(target.recent)) {
      let saved: { cwd: string | null; agent: SavedAgent } | undefined
      if (isPlainObject(target.restore)) {
        const { generation, paneId } = target.restore
        if (typeof generation !== 'number' || !isTerminalId(paneId))
          throw new Error('Invalid saved pane.')
        const pane = await workspaceStore.savedPane(generation, paneId)
        if (pane?.agent) saved = { cwd: pane.cwd, agent: pane.agent }
      } else if (isPlainObject(target.recent)) {
        const { generation, key } = target.recent
        if (typeof generation !== 'number' || typeof key !== 'string' || key.length > 26000)
          throw new Error('Invalid Recent conversation.')
        const identity: unknown = JSON.parse(key)
        if (
          !Array.isArray(identity) ||
          identity.length !== 3 ||
          identity[0] !== provider ||
          typeof identity[1] !== 'string'
        )
          throw new Error('Invalid Recent conversation.')
        const scope: unknown = identity[2]
        if (scope !== null && typeof scope !== 'string')
          throw new Error('Invalid Recent conversation.')
        const catalog = await recentCatalog(generation, provider, identity[1])
        const entry =
          catalog.sessions.find((session) => conversationKey(session) === key) ??
          // Older than Recent lists, as a memory's source can be: found by its ID instead.
          (await findSavedConversation(
            (await workspaceStore.view()).folders,
            provider,
            identity[1],
            scope
          ))
        if (!entry && catalog.errors.length) throw new Error(catalog.errors.join(' '))
        if (entry) saved = { cwd: entry.resumeCwd ?? entry.cwd, agent: entry }
      }
      const id = saved?.agent.providerSessionId
      if (saved?.agent.provider !== provider || !id || !isConversationId(provider, id))
        throw new Error('The saved conversation ID is unavailable.')
      if (!saved.cwd) throw new Error('The saved conversation folder is unavailable.')
      const savedSandbox =
        saved.agent.sandbox &&
        (await projectSandbox(saved.agent.sandbox, saved.agent.project, saved.cwd))
      const profile = await conversationProfile(provider, savedSandbox)
      const directory = await existingDirectory(saved.cwd)
      const resumed = {
        ...profile,
        args: [...profile.args, ...workerLaunchArgs(provider, { resume: id }).options]
      }
      if (savedSandbox) {
        if (
          !isPlainObject(target.restore) ||
          target.restore.generation !== (await workspaceStore.view()).terminalGeneration
        )
          throw new Error('The workspace has changed.')
        return launch(
          event.sender,
          provider,
          resumed,
          saved.agent.project,
          { ...size, cwd: directory, sandbox: savedSandbox },
          id
        )
      }
      if (
        isPlainObject(target.recent) &&
        target.recent.generation !== (await workspaceStore.view()).terminalGeneration
      )
        throw new Error('The workspace has changed.')
      const identities = new Set<string>()
      const ambiguous = new Set<string>()
      const collect = (pane: PaneLayout): void => {
        if (pane.kind === 'split') {
          collect(pane.first)
          collect(pane.second)
        } else if (pane.agent) {
          const key = conversationKey({ ...pane.agent, cwd: pane.cwd })
          if (!key) return
          if (identities.has(key)) ambiguous.add(key)
          identities.add(key)
        }
      }
      for (const tab of (await workspaceStore.view()).terminals?.tabs ?? []) collect(tab.layout)
      return launch(
        event.sender,
        provider,
        resumed,
        saved.agent.project,
        { ...size, cwd: directory },
        id,
        (launchId) =>
          workerConversationReopened(
            launchId,
            { provider, sessionId: id, cwd: directory },
            [...ambiguous],
            [...identities]
          )
      )
    }
    if (isPlainObject(target.github)) {
      const request = target.github
      // Everything is checked while GitHub is on; the launch itself is an ordinary one.
      const start = await whileFeatureOn('github', async () => {
        const checked = await githubLaunch(request)
        const selection =
          sandbox === undefined
            ? undefined
            : await projectSandbox(sandbox, checked.project, checked.cwd)
        const profile = await conversationProfile(provider, selection)
        const directory = await existingDirectory(checked.cwd)
        if (checked.generation !== (await workspaceStore.view()).terminalGeneration)
          throw new Error('The workspace has changed.')
        return { ...checked, directory, selection, profile }
      })
      const added = workerLaunchArgs(provider, { prompt: start.prompt })
      return launch(
        event.sender,
        provider,
        { ...start.profile, args: [...start.profile.args, ...added.options] },
        start.project,
        {
          ...size,
          cwd: start.directory,
          ...(start.selection && { sandbox: start.selection })
        },
        undefined,
        undefined,
        added.last
      )
    }
    if (isTerminalId(target.sourceTerminalId)) {
      const placement = terminalSessions.directory(event.sender, target.sourceTerminalId)
      if (!placement) throw new Error('The original terminal is no longer available.')
      cwd = placement.cwd
      const linked = worktreeStore.view().find((entry) => agentFolders(entry).includes(cwd))
      project =
        placement.project ??
        folders.find((folder) => folder.path === cwd)?.path ??
        linked?.folder ??
        null
    } else {
      if (
        typeof target.project !== 'string' ||
        typeof target.cwd !== 'string' ||
        !folders.some((folder) => folder.path === target.project)
      )
        throw new Error('Choose a project in the current workspace.')
      project = target.project
      cwd = target.cwd
      const linked = worktreeStore.view().find((entry) => entry.folder === project)
      if (cwd !== project && !agentFolders(linked).includes(cwd))
        throw new Error('Choose a worktree belonging to this project.')
    }
    const selection =
      sandbox === undefined ? undefined : await projectSandbox(sandbox, project, cwd)
    return launch(
      event.sender,
      provider,
      await settingsStore.agentProfile(provider, selection),
      project,
      {
        ...size,
        cwd: await existingDirectory(cwd),
        ...(selection && { sandbox: selection })
      }
    )
  })
}
