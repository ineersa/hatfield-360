import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, type WebContents } from 'electron'
import { AGENT_CHANNELS, type AgentProvider, type AgentWorkerRequest } from '../../shared/agent-api'
import { DEFAULT_SETTINGS } from '../../shared/settings-api'
import { launchPane } from '../agent-status/agent-sessions'
import { settingsStore } from '../settings/settings-store'
import { terminalSessions } from '../terminal/terminal-sessions'
import { workspaceStore } from '../workspace/workspace-store'
import type { WorkerHost, WorkerLaunch } from './worker-host'
import { workerRecordsFile } from './worker-records-file'

/** How long the window has to open a worker's pane before its lead is told the start failed. */
const OPEN_LIMIT_MS = 30_000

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

function send(owner: WebContents, request: AgentWorkerRequest): void {
  if (!owner.isDestroyed()) owner.send(AGENT_CHANNELS.worker, request)
}

/** Workers as panes of the lead's window, started from the Settings profiles. */
export function workerPanes(): WorkerHost {
  let cap = DEFAULT_SETTINGS['agents.workersPerLead']
  const applyCap = ({ values }: { values: { 'agents.workersPerLead': number } }) => {
    cap = values['agents.workersPerLead']
  }
  settingsStore.onChange(applyCap)
  void settingsStore.view().then(applyCap, () => undefined)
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
        }, OPEN_LIMIT_MS)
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
      // Escape interrupts a turn in Claude Code and Hatfield.
      terminalSessions.write(pane.owner, pane.terminalId, '\x1b')
      return Promise.resolve()
    },
    closePane: (launchId) => {
      const pane = launchPane(launchId)
      if (!pane) return Promise.reject(new Error("The worker's pane is gone."))
      send(pane.owner, { kind: 'close', terminalId: pane.terminalId })
      return Promise.resolve()
    },
    folders: async () =>
      (await workspaceStore.view()).folders
        .filter((folder) => !folder.missing)
        .map(({ name, path }) => ({ name, path })),
    cap: () => cap,
    loadRecords: records.load,
    saveRecords: records.save
  }
}
