import type { RecentCatalog } from './recent-conversation'
import type { TaskDetailsRequest } from './task-board-api'
import type { TerminalSession } from './terminal-api'

export const AGENT_PROVIDERS = { hatfield: 'Hatfield', claude: 'Claude', agy: 'AGY' } as const
export type AgentProvider = keyof typeof AGENT_PROVIDERS
/** Every provider, in the order menus and Settings list them. */
export const AGENT_PROVIDER_LIST: readonly AgentProvider[] = ['hatfield', 'claude', 'agy']
export const isAgentProvider = (value: unknown): value is AgentProvider =>
  AGENT_PROVIDER_LIST.some((provider) => provider === value)
export type AgentProfile = {
  executable: string
  args: string[]
  /** Variables added to the agent's environment. */
  env: Record<string, string>
}
type AgentTarget =
  | { project: string; cwd: string }
  /** A launch started from a task on the Tasks board: main checks the task and builds its prompt. */
  | { project: string; cwd: string; generation: number; task: TaskDetailsRequest }
  | { sourceTerminalId: string }
  | { recent: { generation: number; key: string } }
  | { restore: { generation: number; paneId: string } }
  /** A worker main asked this window to open; the ticket names what to run. */
  | { worker: string }
  /** A launch chosen in the GitHub view, as `prepareGitHubLaunch` named it; it starts once. */
  | { github: string }
export type SandboxKey = { root: string; name: string }
export type AgentLaunch = { provider: AgentProvider; target: AgentTarget; sandbox?: SandboxKey }
export type AgentSchedule = {
  /** Plain text, such as "Every 5 minutes" or a cron expression. */
  label: string
  recurring: boolean
  /** Epoch milliseconds, or null when the provider can't predict it. */
  nextRunAt: number | null
}
/** How many colours tell leads and their workers apart. */
export const PEER_GROUP_COUNT = 10
/** An assistant's place among the app's messaging peers. */
export type AgentPeer = {
  /** The name other assistants address it by. */
  name: string
  /** Whether another assistant, its lead, started it. */
  worker: boolean
  /** A worker's lead by name; null for a lead, and for a worker whose lead is closed. */
  lead: string | null
  /** The colour, from 0 up to PEER_GROUP_COUNT, a lead with open workers shares with them; null for a peer that neither leads nor is led. */
  group: number | null
}
export type AgentSession = {
  id: string
  terminalId: string
  /** A lead-started pane's one-time default, applied when its first conversation is published. */
  initiallyMuted?: boolean
  /** Name and scope of the sandbox profile, never its command or credentials. */
  sandbox?: string
  sandboxRoot?: string
  provider: AgentProvider
  providerSessionId: string | null
  title: string | null
  project: string | null
  worktree: string | null
  cwd: string
  process: 'running' | 'exited' | 'unknown'
  activity: 'working' | 'idle' | 'unknown'
  runningChildren: number | null
  runningScripts: number | null
  tool: string | null
  wait: 'permission' | 'question' | 'external-input' | null
  outcome: 'completed' | 'failed' | 'cancelled' | 'unknown' | null
  /** Null when the provider doesn't report schedules. */
  schedules: AgentSchedule[] | null
  /** What started the latest reported turn. */
  trigger: 'user' | 'schedule' | null
  /** Null for a session the app didn't launch, and once its process has exited. */
  peer: AgentPeer | null
  /** The peer name its mail is kept under, also once it has closed; absent for one that never had one. */
  mailbox?: string
  updatedAt: number
}
export type AgentSnapshot = {
  revision: number
  /** Oldest record first. Updating an existing record does not change its position. */
  sessions: AgentSession[]
}
/** Main asks the window to open a pane for a worker, or to close a worker's pane. */
export type AgentWorkerRequest =
  | { kind: 'open'; provider: AgentProvider; ticket: string; cwd: string }
  /** The window answers a close with `answerWorkerClose`: a pane the user pinned stays open. */
  | { kind: 'close'; terminalId: string; ticket: string }
export type AgentNotification = {
  ownerWindowFocusedAndVisible: boolean
  provider: AgentProvider
  providerSessionId: string
  /** The conversation title the provider reported, if any. */
  title: string | null
  terminalId: string
  message:
    | { kind: 'needs-input' | 'failed' }
    /** `response` is the final assistant text the provider reported, up to 2,000 Unicode scalar values. */
    | { kind: 'completed'; response: string | null }
    | { kind: 'explicit'; title: string; body: string }
}
export const AGENT_CHANNELS = {
  launch: 'agent:launch',
  recent: 'agent:recent',
  get: 'agent:get',
  changed: 'agent:changed',
  notification: 'agent:notification',
  worker: 'agent:worker',
  workerClose: 'agent:worker-close'
} as const
export type AgentApi = {
  launchAgent: (request: AgentLaunch & { cols: number; rows: number }) => Promise<TerminalSession>
  getRecentConversations: (generation: number) => Promise<RecentCatalog>
  getAgentSessions: () => Promise<AgentSnapshot>
  subscribeAgentNotifications: (callback: (notice: AgentNotification) => void) => () => void
  subscribeWorkerRequests: (callback: (request: AgentWorkerRequest) => void) => () => void
  answerWorkerClose: (ticket: string, closed: boolean) => Promise<void>
  subscribeAgentSessions: (callback: (snapshot: AgentSnapshot) => void) => () => void
}
