import { conversationKey, type RecentCatalog } from '../../shared/recent-conversation'
import { listClaudeCatalog } from '../workspace/claude-catalog'
import { listHatfieldCatalog } from '../workspace/hatfield-catalog'
import { basename } from 'node:path'
import { BrowserWindow } from 'electron'
import {
  AGENT_CHANNELS,
  type AgentNotification,
  type AgentProfile,
  type AgentProvider
} from '../../shared/agent-api'
import { workerLaunchArgs } from '../agent-mail/worker-launch-args'
import {
  answerWorkerClose,
  takeWorkerTicket,
  workerConversationReopened
} from '../agent-mail/worker-panes'
import { isPlainObject } from '../../shared/plain-object'
import { agentSnapshot, trackAgentSessions } from '../agent-status/agent-sessions'
import { worktreeStore } from '../git/worktree-store'
import { linkedWorktrees } from '../../shared/project-repositories'
import { settingsStore } from '../settings/settings-store'
import { gridSize, isTerminalId } from '../terminal/terminal-request'
import { terminalSessions } from '../terminal/terminal-sessions'
import { workspaceStore } from '../workspace/workspace-store'
import { existingDirectory } from './terminal-ipc'
import { handleTrusted } from './trusted-ipc'

async function recentCatalog(
  generation: unknown,
  provider?: AgentProvider,
  sessionId?: string
): Promise<RecentCatalog> {
  const workspace = await workspaceStore.view()
  if (generation !== workspace.terminalGeneration) throw new Error('The workspace has changed.')
  const projects = worktreeStore.view()
  const now = Date.now()
  const [claude, hatfield] = await Promise.all([
    provider === 'hatfield'
      ? Promise.resolve({ sessions: [], errors: [] })
      : listClaudeCatalog(workspace.folders, projects, now, sessionId).then(
          (sessions) => ({ sessions, errors: [] }),
          () => ({
            sessions: [],
            errors: ['Claude: could not read the session catalog.']
          })
        ),
    provider === 'claude'
      ? Promise.resolve({ sessions: [], errors: [], scopeAliases: new Map<string, string>() })
      : settingsStore.agentProfile('hatfield').then(
          (profile) => listHatfieldCatalog(workspace.folders, projects, profile, now),
          // The catalog runs the profile's program: with no usable profile nothing is run.
          (error: unknown) => ({
            sessions: [],
            errors: [error instanceof Error ? error.message : String(error)],
            scopeAliases: new Map<string, string>()
          })
        )
  ])
  if (generation !== (await workspaceStore.view()).terminalGeneration)
    throw new Error('The workspace has changed.')
  return {
    sessions: [...claude.sessions, ...hatfield.sessions].toSorted(
      (a, b) => b.lastModified - a.lastModified
    ),
    errors: [...claude.errors, ...hatfield.errors],
    scopeAliases: hatfield.scopeAliases
  }
}

const isConversationId = (provider: AgentProvider, id: string): boolean =>
  provider === 'hatfield'
    ? /^\d+$/.test(id)
    : /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)

/** The provider's profile, for a launch that chooses the conversation, prompt and folder itself. */
async function conversationProfile(provider: AgentProvider): Promise<AgentProfile> {
  const profile = await settingsStore.agentProfile(provider)
  const directClaudePrompt =
    provider === 'claude' &&
    basename(profile.executable) === 'claude' &&
    !!profile.args[0] &&
    !profile.args[0].startsWith('-')
  if (
    directClaudePrompt ||
    profile.args.some((arg) =>
      /^(?:--(?:resume|continue|fork-session|from-pr|session-id|prompt|print|cwd|storage)(?:=|$)|-[rcp]|--)$/u.test(
        arg.split('=')[0] ?? ''
      )
    )
  )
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
    if (
      !isPlainObject(value) ||
      (value.provider !== 'hatfield' && value.provider !== 'claude') ||
      !isPlainObject(value.target)
    )
      throw new Error('Invalid agent launch request.')
    const size = gridSize(value.cols, value.rows)
    if (!size) throw new Error('Invalid agent terminal size.')
    const { target, provider } = value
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
          added.last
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
    const folders = (await workspaceStore.view()).folders.filter((folder) => !folder.missing)
    let cwd: string
    let project: string | null
    if (isPlainObject(target.restore) || isPlainObject(target.recent)) {
      let saved:
        | {
            cwd: string | null
            agent: { provider: string; providerSessionId: string | null; project: string | null }
          }
        | undefined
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
        const catalog = await recentCatalog(generation, provider, identity[1])
        const entry = catalog.sessions.find((session) => conversationKey(session) === key)
        if (!entry && catalog.errors.length) throw new Error(catalog.errors.join(' '))
        if (entry) saved = { cwd: entry.resumeCwd ?? entry.cwd, agent: entry }
      }
      const id = saved?.agent.providerSessionId
      if (saved?.agent.provider !== provider || !id || !isConversationId(provider, id))
        throw new Error('The saved conversation ID is unavailable.')
      if (!saved.cwd) throw new Error('The saved conversation folder is unavailable.')
      const profile = await conversationProfile(provider)
      const directory = await existingDirectory(saved.cwd)
      if (
        isPlainObject(target.recent) &&
        target.recent.generation !== (await workspaceStore.view()).terminalGeneration
      )
        throw new Error('The workspace has changed.')
      return launch(
        event.sender,
        provider,
        {
          ...profile,
          args: [
            ...profile.args,
            ...(provider === 'hatfield' ? [`--resume=${id}`] : ['--resume', id])
          ]
        },
        saved.agent.project,
        { ...size, cwd: directory },
        id,
        (launchId) =>
          workerConversationReopened(launchId, { provider, sessionId: id, cwd: directory })
      )
    }
    if (isTerminalId(target.sourceTerminalId)) {
      const placement = terminalSessions.directory(event.sender, target.sourceTerminalId)
      if (!placement) throw new Error('The original terminal is no longer available.')
      cwd = placement.cwd
      const linked = worktreeStore
        .view()
        .find((entry) => linkedWorktrees(entry).some((tree) => tree.path === cwd && !tree.prunable))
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
      if (
        cwd !== project &&
        !linkedWorktrees(linked).some((tree) => tree.path === cwd && !tree.prunable)
      )
        throw new Error('Choose a worktree belonging to this project.')
    }
    return launch(event.sender, provider, await settingsStore.agentProfile(provider), project, {
      ...size,
      cwd: await existingDirectory(cwd)
    })
  })
}
