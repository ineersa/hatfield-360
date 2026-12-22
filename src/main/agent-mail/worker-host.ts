import type { MailProvider, MailWorkerRequested } from './agent-mail-protocol'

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

export type WorkerRequestedSettings = MailWorkerRequested

/** A durable lead-worker relation, whether its worker is open or closed. */
export type WorkerRecord = {
  lead: string
  name: string
  provider: MailProvider
  sessionId: string
  /** The workspace folder's name, for showing, and its path, which says where the conversation lives. */
  folder: string
  path: string
  /** Omitted on older records written before requested settings were tracked (unknown, not "none requested"). */
  requested?: WorkerRequestedSettings
}

/** A conversation of Recent history, which start_worker can open as a worker. */
export type SavedConversation = {
  provider: MailProvider
  sessionId: string
  /** The project folder it resumes in; undefined when that is no folder start_worker accepts. */
  folder: WorkspaceFolder | undefined
  title: string | null
  lastModified: number
}

/** What the mail server needs from the rest of the app to run workers. */
export type WorkerHost = {
  /** Opens an agent pane and resolves with its launch ID once the launch is registered. */
  launch: (request: WorkerLaunch) => Promise<string>
  /** Interrupts the launch's current turn. */
  stopTurn: (launchId: string) => Promise<void>
  /** Closes the launch's pane; false when it stays open because the user pinned it. */
  closePane: (launchId: string) => Promise<boolean>
  /**
   * Calls back, before the program starts, when the app reopens a conversation outside resume_worker;
   * answers the settings to pass when it is a worker's.
   */
  onReopened: (
    listener: (
      launchId: string,
      conversation: { provider: MailProvider; sessionId: string; cwd: string },
      ambiguous?: string[],
      saved?: string[]
    ) => Pick<WorkerLaunch, 'model' | 'reasoning'>
  ) => void
  folders: () => Promise<WorkspaceFolder[]>
  /** Recent history, newest first, as the sidebar lists it; with a session ID, only that ID's conversations. */
  recent: (sessionId?: string) => Promise<SavedConversation[]>
  /** Open workers allowed per lead; 0 turns workers off. */
  cap: () => number
  /** False for a harness turned off in Settings: no worker runs on it. */
  enabled: (provider: MailProvider) => boolean
  loadRecords: () => Promise<WorkerRecord[]>
  saveRecords: (records: WorkerRecord[]) => Promise<void>
}
