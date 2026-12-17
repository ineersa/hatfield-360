import type { AgentSession, SandboxKey } from './agent-api'

export type SavedAgent = Pick<
  AgentSession,
  'provider' | 'providerSessionId' | 'title' | 'project'
> & { sandbox?: SandboxKey }

export function savedAgent(session: AgentSession): SavedAgent {
  const { provider, providerSessionId, title, project, sandbox, sandboxRoot } = session
  if (sandbox !== undefined && !sandboxRoot) throw new Error('Missing sandbox folder.')
  return {
    provider,
    providerSessionId,
    title,
    project,
    ...(sandbox && sandboxRoot ? { sandbox: { name: sandbox, root: sandboxRoot } } : {})
  }
}

export type PaneLeaf = {
  kind: 'pane'
  id: string
  cwd: string | null
  agent?: SavedAgent
  terminalId?: string
}
export type PaneLayout =
  | PaneLeaf
  | {
      kind: 'split'
      direction: 'vertical' | 'horizontal'
      ratio: number
      first: PaneLayout
      second: PaneLayout
    }
export type SavedTerminalTab = {
  id: string
  cwd: string | null
  label: string
  activePane: string | null
  layout: PaneLayout
}
export type TerminalLayout = {
  tabs: SavedTerminalTab[]
  activeTabId: string | null
  /** Pinned conversations (`pinKey`), kept only while one of the saved panes holds them. */
  pinned?: string[]
  /** Conversations whose agent notifications are dropped (`pinKey`), kept like `pinned`. */
  muted?: string[]
}
