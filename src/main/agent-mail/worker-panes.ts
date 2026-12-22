import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, type WebContents } from 'electron'
import { AGENT_CHANNELS, type AgentProvider, type AgentWorkerRequest } from '../../shared/agent-api'
import { agentEnabled, DEFAULT_SETTINGS, type Settings } from '../../shared/settings-api'
import type { WorkspaceView } from '../../shared/workspace-api'
import { launchPane } from '../agent-status/agent-sessions'
import { settingsStore } from '../settings/settings-store'
import { terminalSessions } from '../terminal/terminal-sessions'
import { listRecentCatalog } from '../workspace/recent-catalog'
import { workspaceStore } from '../workspace/workspace-store'
import type { SavedConversation, WorkerHost, WorkerLaunch } from './worker-host'
import { interruptKey } from './worker-launch-args'
import { workerRecordsFile } from './worker-records-file'

/** How long the window has to open or close a worker's pane before its lead is told it failed. */
const WINDOW_LIMIT_MS = 30_000

type Ticket = {
  owner: WebContents
  request: WorkerLaunch
  /** The pane's launch is registered, or it couldn't start; the first call settles the start. */
  settle: (outcome: { launchId: string } | { error: Error }) => void
}
const tickets = new Map<string, Ticket & { timer: ReturnType<typeof setTimeout> }>()

/** The worker a window was asked to open, once: the launch request then owns settling it. */
export function takeWorkerTicket(
  owner: WebContents,
  id: string,
  provider: AgentProvider
): Ticket | undefined {
  const ticket = tickets.get(id)
  if (!ticket || ticket.owner !== owner || ticket.request.provider !== provider) return undefined
  tickets.delete(id)
  clearTimeout(ticket.timer)
  return ticket
}

type Close = { owner: WebContents; settle: (closed: boolean) => void }
const closes = new Map<string, Close & { timer: ReturnType<typeof setTimeout> }>()

/** The window's answer to a close it was asked for: whether the pane closed. */
export function answerWorkerClose(owner: WebContents, id: string, closed: boolean): void {
  const close = closes.get(id)
  if (close?.owner !== owner) return
  closes.delete(id)
  clearTimeout(close.timer)
  close.settle(closed)
}

type Reopened = Parameters<WorkerHost['onReopened']>[0]
let reopened: Reopened | undefined

/** The app is reopening a conversation in a pane: a closed worker's is that worker again. */
export const workerConversationReopened: Reopened = (launchId, conversation, ambiguous, saved) =>
  reopened?.(launchId, conversation, ambiguous, saved) ?? {}

// Only folders shown in Projects: the Agents list groups by them, so a worker is listed under its own.
// A lead names the folder it starts a worker in: two with one name go by their paths instead.
function projectFolders(folders: WorkspaceView['folders']) {
  const projects = folders.filter((folder) => folder.kind === 'project' && !folder.missing)
  return projects.map(({ name, path }) => ({
    name: projects.filter((other) => other.name === name).length > 1 ? path : name,
    path
  }))
}

function send(owner: WebContents, request: AgentWorkerRequest): void {
  if (!owner.isDestroyed()) owner.send(AGENT_CHANNELS.worker, request)
}

/** Workers as panes of the lead's window, started from the Settings profiles. */
export function workerPanes(): WorkerHost {
  let settings = DEFAULT_SETTINGS
  const apply = ({ values }: { values: Settings }) => {
    settings = values
  }
  settingsStore.onChange(apply)
  void settingsStore.view().then(apply, () => undefined)
  const records = workerRecordsFile(() => join(app.getPath('userData'), 'closed-workers.json'))
  return {
    launch: (request) => {
      const owner = launchPane(request.lead)?.owner
      if (!owner || owner.isDestroyed())
        return Promise.reject(new Error("The lead's window is gone."))
      return new Promise((resolve, reject) => {
        const id = randomUUID()
        let settled = false
        const settle: Ticket['settle'] = (outcome) => {
          if (settled) return
          settled = true
          if ('launchId' in outcome) resolve(outcome.launchId)
          else reject(outcome.error)
        }
        const timer = setTimeout(() => {
          tickets.delete(id)
          settle({ error: new Error("The window didn't open the worker's pane.") })
        }, WINDOW_LIMIT_MS)
        tickets.set(id, { owner, request, settle, timer })
        send(owner, {
          kind: 'open',
          provider: request.provider,
          ticket: id,
          cwd: request.folder.path
        })
      })
    },
    stopTurn: (launchId) => {
      const pane = launchPane(launchId)
      if (!pane) return Promise.reject(new Error("The worker's pane is gone."))
      terminalSessions.write(pane.owner, pane.terminalId, interruptKey(pane.provider))
      return Promise.resolve()
    },
    closePane: (launchId) => {
      const pane = launchPane(launchId)
      if (!pane) return Promise.reject(new Error("The worker's pane is gone."))
      return new Promise((resolve, reject) => {
        const ticket = randomUUID()
        const timer = setTimeout(() => {
          closes.delete(ticket)
          reject(new Error("The window didn't answer the worker's close."))
        }, WINDOW_LIMIT_MS)
        closes.set(ticket, { owner: pane.owner, settle: resolve, timer })
        send(pane.owner, { kind: 'close', terminalId: pane.terminalId, ticket })
      })
    },
    onReopened: (listener) => {
      reopened = listener
    },
    folders: async () => projectFolders((await workspaceStore.view()).folders),
    recent: async (sessionId) => {
      const { folders } = await workspaceStore.view()
      // Claude's IDs are listed in lower case; Hatfield's are digits.
      const wanted = sessionId?.toLowerCase()
      const catalog = await listRecentCatalog(folders, undefined, wanted)
      if (catalog.errors.length) console.error('Reading Recent history failed:', catalog.errors)
      const scope = (path: string) => catalog.scopeAliases.get(path) ?? path
      const projects = projectFolders(folders)
      return catalog.sessions.flatMap((entry): SavedConversation[] => {
        if (wanted !== undefined && entry.providerSessionId !== wanted) return []
        const cwd = entry.resumeCwd ?? entry.cwd
        return [
          {
            provider: entry.provider,
            sessionId: entry.providerSessionId,
            folder:
              cwd === null
                ? undefined
                : projects.find((folder) => scope(folder.path) === scope(cwd)),
            title: entry.title,
            lastModified: entry.lastModified
          }
        ]
      })
    },
    cap: () => settings['agents.workersPerLead'],
    enabled: (provider) => agentEnabled(settings, provider),
    loadRecords: records.load,
    saveRecords: records.save
  }
}
