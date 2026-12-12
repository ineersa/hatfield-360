import type { PaneLayout, SavedTerminalTab } from '../../../shared/terminal-workspace-api'
import type { AgentProvider } from '../../../shared/agent-api'
import type { WorkspaceView } from '../../../shared/workspace-api'
import { mainErrorMessage } from '@/lib/main-error-message'
import { notify } from './notification-store'
import { tabTitle, useTerminalStore } from './terminal-store'

let generation: number | undefined
const tabs = new Map<string, SavedTerminalTab>()
let queued = false

/** The agent in the tab's first pane, which the tab was opened with. */
function firstPaneProvider(layout: PaneLayout): AgentProvider | undefined {
  return layout.kind === 'pane' ? layout.agent?.provider : firstPaneProvider(layout.first)
}

export function hydrateTerminals(workspace: WorkspaceView): void {
  if (generation === workspace.terminalGeneration) return
  generation = workspace.terminalGeneration
  tabs.clear()
  for (const tab of workspace.terminals?.tabs ?? []) tabs.set(tab.id, tab)
  useTerminalStore.setState({
    tabs: [...tabs.values()].map((tab) => {
      const provider = firstPaneProvider(tab.layout)
      return {
        id: tab.id,
        label: tab.label,
        cwd: tab.cwd,
        title: tabTitle(tab.label, provider),
        ...(provider ? { provider } : {}),
        saved: tab,
        generation: workspace.terminalGeneration
      }
    }),
    paneByTab: {},
    tabTerminals: {},
    pinned: workspace.terminals?.pinned ?? [],
    muted: workspace.terminals?.muted ?? [],
    activeTabId: workspace.terminals?.activeTabId ?? null
  })
}

export function checkpointTab(owner: number | undefined, tab: SavedTerminalTab): void {
  if (owner !== generation) return
  tabs.set(tab.id, tab)
  checkpointTerminals()
}

function checkpointTerminals(): void {
  if (queued || generation === undefined) return
  const owner = generation
  queued = true
  queueMicrotask(() => {
    queued = false
    if (owner !== generation) return
    const state = useTerminalStore.getState()
    const open = new Set(state.tabs.map((tab) => tab.id))
    for (const id of tabs.keys()) if (!open.has(id)) tabs.delete(id)
    // Saved in the order tabs were opened; the strip puts pinned ones first when it draws them.
    const { pinned, muted } = state
    void window.desktop
      .checkpointTerminals(owner, {
        tabs: state.tabs.flatMap(({ id }) => tabs.get(id) ?? []),
        activeTabId: state.activeTabId,
        ...(pinned.length ? { pinned } : {}),
        ...(muted.length ? { muted } : {})
      })
      .then((kept) => {
        // Main drops a pin or mute once no saved pane holds its conversation, e.g. after the agent exited.
        if (kept === null || owner !== generation) return
        const { setPinned, setMuted } = useTerminalStore.getState()
        for (const key of pinned) if (!kept.includes(key)) setPinned(key, false)
        for (const key of muted) if (!kept.includes(key)) setMuted(key, false)
      })
      .catch((error: unknown) =>
        notify({
          severity: 'error',
          title: 'Could not save terminals',
          body: mainErrorMessage(error)
        })
      )
  })
}

export function connectTerminalWorkspace(): void {
  window.desktop.subscribeAgentSessions(checkpointTerminals)
  useTerminalStore.subscribe((state, previous) => {
    if (
      state.tabs !== previous.tabs ||
      state.activeTabId !== previous.activeTabId ||
      state.pinned !== previous.pinned ||
      state.muted !== previous.muted ||
      state.tabTerminals !== previous.tabTerminals
    )
      checkpointTerminals()
  })
}

export function currentTerminalGeneration(): number | undefined {
  return generation
}
