import type { AgentSession } from './agent-api'

type SavedAgent = Pick<AgentSession, 'provider' | 'providerSessionId' | 'title' | 'project'>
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
