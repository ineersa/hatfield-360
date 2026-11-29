import type { MailProvider } from './agent-mail-protocol'

/** A folder of the open workspace, by the name the workspace shows. */
type WorkspaceFolder = { name: string; path: string }

export type WorkerLaunch = {
  /** The launch ID of the lead asking: the worker opens in its window. */
  lead: string
  provider: MailProvider
  folder: WorkspaceFolder
  /** The first turn; a resume without one opens the conversation idle. */
  prompt?: string
  model?: string
  reasoning?: string
  /** The provider session ID of the conversation to resume. */
  resume?: string
}

/** A closed worker its lead can resume, kept under the lead's provider session ID. */
export type WorkerRecord = {
  lead: string
  name: string
  provider: MailProvider
  sessionId: string
  folder: string
}

/** What the mail server needs from the rest of the app to run workers. */
export type WorkerHost = {
  /** Opens an agent pane and resolves with its launch ID once the launch is registered. */
  launch: (request: WorkerLaunch) => Promise<string>
  /** Interrupts the launch's current turn. */
  stopTurn: (launchId: string) => Promise<void>
  /** Closes the launch's pane. */
  closePane: (launchId: string) => Promise<void>
  folders: () => Promise<WorkspaceFolder[]>
  /** Open workers allowed per lead; 0 turns workers off. */
  cap: () => number
  loadRecords: () => Promise<WorkerRecord[]>
  saveRecords: (records: WorkerRecord[]) => Promise<void>
}
