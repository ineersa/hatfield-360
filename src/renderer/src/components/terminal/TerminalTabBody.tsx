import { checkpointTab, currentTerminalGeneration } from '@/state/terminal-workspace'
import { closeUnlessPinned } from '@/state/pinned-close'
import { conversationKey } from '../../../../shared/recent-conversation'
import { savedAgent, type PaneLeaf } from '../../../../shared/terminal-workspace-api'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { AgentLaunch, AgentSession } from '../../../../shared/agent-api'
import { useEffect, useRef, useState } from 'react'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { terminalShortcutLabel } from '@/lib/keymap-match'
import { useKeymapStore } from '@/state/keymap-store'
import { useTerminalStore, type TerminalTab } from '@/state/terminal-store'
import { clearExited, startPaneShell, type PaneShell } from './pane-shell'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { fulfilGitHubLaunch } from '@/state/github-terminal-link-store'
import { fulfilTaskLaunch, taskLaunchPending } from '@/state/task-terminal-link-store'
import {
  currentGpuAcceleration,
  currentTerminalOptions,
  useTerminalAppearance
} from './terminal-appearance'
import { bindClipboardKeys, bindProgramCopy } from './terminal-clipboard'
import { TerminalContextMenu } from './TerminalContextMenu'
import { TerminalFindBar } from './TerminalFindBar'
import { openTerminalLink } from './terminal-link'
import { terminalTabControllers } from './terminal-tab-controllers'

/** One tab's split panes; mounted while the tab is open, so its shells live while it is hidden. */
export function TerminalTabBody({
  tab,
  active,
  shown
}: {
  tab: TerminalTab
  /** The tab chosen in the strip. */
  active: boolean
  /** Active and on screen: no other page (Settings, another view) covers the terminals. */
  shown: boolean
}): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const isShown = useRef(shown)
  // Chosen when the tab mounted: its restored Hatfield sessions start ahead of other tabs'.
  const mountedActive = useRef(active)
  const manager = useRef<PaneManager | null>(null)
  // The pane the find bar searches (Find in Terminal), and its input.
  const [findPane, setFindPane] = useState<ManagedPane | null>(null)
  const findInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const element = root.current
    if (!element) return undefined
    const shells = new Map<number, PaneShell>()
    /** The pane a GitHub Launch agent opened its tab for, with its launch, until it starts. */
    const githubLaunches = new Map<number, string>()
    const closeTab = useTerminalStore.getState().closeTab
    const owner = tab.generation ?? currentTerminalGeneration()
    const leaves = new Map<string, PaneLeaf>()
    const checkpoint = () => {
      useTerminalStore.getState().setTabTerminals(
        tab.id,
        panes.getPanes().flatMap(({ container }) => container.dataset.terminalId ?? [])
      )
      const layout = panes.layout((container) => {
        const id = container.dataset.layoutId ?? crypto.randomUUID()
        const leaf = leaves.get(id) ?? { kind: 'pane', id, cwd: tab.cwd }
        return {
          ...leaf,
          ...(container.dataset.terminalId ? { terminalId: container.dataset.terminalId } : {})
        }
      })
      if (layout)
        checkpointTab(owner, {
          id: tab.id,
          label: tab.label,
          cwd: tab.cwd,
          activePane: panes.getActivePane()?.container.dataset.layoutId ?? null,
          layout
        })
    }
    // The folder of the pane focused last: a split makes its new pane active before creating it.
    let splitCwd = tab.cwd
    const publishActivePane = () => {
      const id = panes.getActivePane()?.container.dataset.layoutId
      if (id !== undefined) splitCwd = leaves.get(id)?.cwd ?? tab.cwd
      useTerminalStore
        .getState()
        .setActivePane(tab.id, panes.getActivePane()?.container.dataset.terminalId ?? null)
      checkpoint()
    }
    let nextLaunch = tab.agent
    // A split starts where the pane it splits started, unless told otherwise.
    let nextCwd: string | null | undefined
    const activeCwd = (): string | null => {
      const id = panes.getActivePane()?.container.dataset.layoutId
      return (id === undefined ? undefined : leaves.get(id)?.cwd) ?? tab.cwd
    }
    const create = (pane: ManagedPane, saved?: PaneLeaf) => {
      const leaf = saved ?? {
        kind: 'pane',
        id: crypto.randomUUID(),
        cwd: nextCwd === undefined ? splitCwd : nextCwd
      }
      pane.container.dataset.layoutId = leaf.id
      leaves.set(leaf.id, leaf)
      if (panes.getActivePane()?.id === pane.id) splitCwd = leaf.cwd ?? tab.cwd
      const agent: AgentLaunch | undefined =
        saved?.agent && owner !== undefined
          ? {
              provider: saved.agent.provider,
              target: { restore: { generation: owner, paneId: leaf.id } }
            }
          : nextLaunch
      nextLaunch = undefined
      if (agent && 'recent' in agent.target)
        pane.container.dataset.pendingConversation = agent.target.recent.key
      else if (saved?.agent) {
        const key = conversationKey({ ...saved.agent, cwd: saved.cwd })
        if (key) pane.container.dataset.pendingConversation = key
      }
      // Only the tab's own first launch fulfils its task launch; restarts and splits never do.
      const firstAgent = !saved && agent !== undefined && agent === tab.agent ? agent : undefined
      const taskLaunch = firstAgent === undefined ? undefined : tab.taskLaunch
      // A GitHub Launch agent's tab: its ticket names the launch, used once.
      const githubLaunch =
        firstAgent !== undefined && 'github' in firstAgent.target
          ? firstAgent.target.github
          : undefined
      if (githubLaunch !== undefined) githubLaunches.set(pane.id, githubLaunch)
      const launched = (terminalId: string | undefined): void => {
        if (taskLaunch !== undefined) fulfilTaskLaunch(taskLaunch, terminalId)
        if (githubLaunch !== undefined) fulfilGitHubLaunch(githubLaunch, terminalId)
      }
      const linking = taskLaunch !== undefined || githubLaunch !== undefined
      bindClipboardKeys(pane.terminal)
      bindProgramCopy(pane.terminal)
      shells.set(
        pane.id,
        startPaneShell(
          pane,
          leaf.cwd,
          () => panes.closePane(pane.id),
          agent,
          linking
            ? () => {
                publishActivePane()
                launched(pane.container.dataset.terminalId)
              }
            : publishActivePane,
          Boolean(saved) || Boolean(agent && 'recent' in agent.target),
          saved?.agent?.provider === 'hatfield' ? { first: mountedActive.current } : undefined,
          () => restart(pane, agent),
          linking ? () => launched(undefined) : undefined,
          // A task's Start agent dropped while its tab waited to start (Tasks turned off) starts nothing.
          taskLaunch === undefined ? undefined : () => taskLaunchPending(taskLaunch)
        )
      )
      checkpoint()
    }
    // The conversation each pane's agent last reported: main drops an agent's record once it exits.
    const lastReported = new Map<number, AgentSession>()
    const noteConversations = (sessions: readonly AgentSession[]) => {
      for (const pane of panes.getPanes()) {
        const live = sessions.find(
          (session) =>
            session.terminalId === pane.container.dataset.terminalId &&
            session.process === 'running'
        )
        if (live?.providerSessionId && (!live.sandbox || live.provider === 'claude'))
          lastReported.set(pane.id, live)
      }
    }
    // Runs an ended pane's program again in place: an agent resumes the conversation it reported,
    // or the one its pane was saved with.
    const restart = (pane: ManagedPane, launched?: AgentLaunch) => {
      const id = pane.container.dataset.layoutId ?? ''
      let leaf = leaves.get(id) ?? { kind: 'pane', id, cwd: tab.cwd }
      const last = lastReported.get(pane.id)
      if (launched && last) {
        // Saved with the pane, so a checkpoint before the new process reports keeps its pin and mute.
        leaf = { ...leaf, cwd: last.cwd, agent: savedAgent(last) }
        leaves.set(id, leaf)
      }
      // Main keeps an ended pane's saved agent, so the pane resumes like one restored at startup.
      // An already-started task launch without a resumable conversation restarts without a new prompt.
      const agent: AgentLaunch | undefined =
        launched && leaf.agent?.providerSessionId && owner !== undefined
          ? { provider: launched.provider, target: { restore: { generation: owner, paneId: id } } }
          : launched && 'task' in launched.target && pane.container.dataset.terminalId !== undefined
            ? {
                provider: launched.provider,
                target: { project: launched.target.project, cwd: launched.target.cwd },
                ...(launched.sandbox && { sandbox: launched.sandbox })
              }
            : launched
      shells.get(pane.id)?.dispose()
      // The ended terminal's ID stays until the new one starts: checkpoints meanwhile keep the
      // pane's saved agent.
      clearExited(pane)
      const key = leaf.agent ? conversationKey({ ...leaf.agent, cwd: leaf.cwd }) : null
      if (agent && 'restore' in agent.target && key)
        pane.container.dataset.pendingConversation = key
      shells.set(
        pane.id,
        startPaneShell(
          pane,
          leaf.cwd,
          () => panes.closePane(pane.id),
          agent,
          publishActivePane,
          false,
          undefined,
          () => restart(pane, agent)
        )
      )
      pane.terminal.focus()
    }
    const panes = new PaneManager(
      element,
      {
        terminalOptions: currentTerminalOptions,
        gpuAcceleration: currentGpuAcceleration,
        onActivePaneChange: publishActivePane,
        onPaneCreated: create,
        onPaneClosed: (paneId) => {
          // Its launch's pane closed by the user while a split keeps the tab: it links nothing now.
          const ticket = githubLaunches.get(paneId)
          githubLaunches.delete(paneId)
          if (ticket !== undefined) fulfilGitHubLaunch(ticket, undefined)
          shells.get(paneId)?.dispose()
          shells.delete(paneId)
          setFindPane((open) => (open?.id === paneId ? null : open))
          if (panes.getPanes().length === 0) closeTab(tab.id)
          else checkpoint()
        },
        closePaneTitle: `Close Pane (${terminalShortcutLabel(useKeymapStore.getState().shell, 'close-pane')})`,
        zoomPaneTitle: `Toggle Pane Zoom (${terminalShortcutLabel(useKeymapStore.getState().shell, 'toggle-zoom')})`,
        requestClosePane: (paneId) => requestClosePane(paneId),
        onLinkClick: openTerminalLink
      },
      checkpoint
    )
    manager.current = panes
    noteConversations(useAgentSessionStore.getState().sessions)
    const stopNoting = useAgentSessionStore.subscribe((state) => noteConversations(state.sessions))
    // A pane running a pinned session closes only once the user confirms.
    const requestClosePane = (paneId: number) => {
      const terminalId = panes.getPanes().find((pane) => pane.id === paneId)?.container
        .dataset.terminalId
      closeUnlessPinned(terminalId ? [terminalId] : [], () => panes.closePane(paneId))
    }
    if (tab.saved) panes.restore(tab.saved.layout, tab.saved.activePane, create)
    else panes.createInitialPane()
    const findTerminal = (id: string) =>
      panes.getPanes().find((item) => item.container.dataset.terminalId === id)
    terminalTabControllers.set(tab.id, {
      hasTerminal: (id) => findTerminal(id) !== undefined,
      isLive: (id) => {
        const pane = findTerminal(id)
        return pane !== undefined && pane.container.dataset.exited === undefined
      },
      run: (command) => {
        const activePane = panes.getActivePane()
        if (command === 'focus-next-pane') panes.focusSibling(1)
        else if (command === 'focus-previous-pane') panes.focusSibling(-1)
        else if (!activePane) return
        else if (command === 'split-right') panes.splitPane(activePane.id, 'vertical')
        else if (command === 'split-down') panes.splitPane(activePane.id, 'horizontal')
        else if (command === 'toggle-zoom') panes.toggleZoom()
        else if (command === 'find') {
          // Pressed again while the bar is open in this pane: back to its text, selected to retype.
          const input = findInput.current
          if (input && activePane.container.contains(input)) {
            input.focus()
            input.select()
          } else setFindPane(activePane)
        } else requestClosePane(activePane.id)
      },
      closeTerminal: (id, ask) => {
        const pane = findTerminal(id)
        if (!pane) return false
        if (ask) requestClosePane(pane.id)
        else panes.closePane(pane.id)
        return true
      },
      selectTerminal: (id) => {
        const pane = findTerminal(id)
        if (!pane) return false
        panes.setActivePane(pane.id, isShown.current)
        return true
      },
      selectPendingConversation: (keys, reported) => {
        const pane = panes
          .getPanes()
          .find(
            ({ container: { dataset } }) =>
              dataset.pendingConversation !== undefined &&
              keys.has(dataset.pendingConversation) &&
              !dataset.exited &&
              (!dataset.terminalId || !reported.has(dataset.terminalId))
          )
        if (!pane) return false
        panes.setActivePane(pane.id, isShown.current)
        return true
      },
      splitConversation: (agent, cwd) => {
        const pane = panes.getActivePane()
        if (!pane) return false
        nextLaunch = agent
        nextCwd = cwd
        try {
          return panes.splitPane(pane.id, 'vertical') !== null
        } finally {
          nextLaunch = undefined
          nextCwd = undefined
        }
      },
      launchSplit: (provider, sandbox) => {
        const pane = panes.getActivePane()
        const sourceTerminalId = pane?.container.dataset.terminalId
        if (!pane || !sourceTerminalId || pane.container.dataset.exited) return
        nextLaunch = {
          provider,
          target: { sourceTerminalId },
          ...(sandbox && { sandbox })
        } satisfies AgentLaunch
        try {
          panes.splitPane(pane.id, 'vertical')
        } finally {
          nextLaunch = undefined
        }
      },
      focus: () => panes.getActivePane()?.terminal.focus(),
      activeCwd,
      isShown: () => isShown.current
    })
    return () => {
      terminalTabControllers.delete(tab.id)
      setFindPane(null)
      stopNoting()
      for (const shell of shells.values()) shell.dispose()
      shells.clear()
      panes.destroy()
      manager.current = null
    }
  }, [tab])

  useTerminalAppearance(manager)

  useEffect(() => {
    isShown.current = shown
  }, [shown])

  // Showing the terminals again (a tab chosen, back from Settings or another view) gives them the keys.
  useEffect(() => {
    if (shown) terminalTabControllers.get(tab.id)?.focus()
  }, [shown, tab.id])

  return (
    <>
      <TerminalContextMenu
        activeTerminal={() => manager.current?.getActivePane()?.terminal ?? null}
        activeTerminalId={() =>
          manager.current?.getActivePane()?.container.dataset.terminalId ?? null
        }
        activeCwd={() => terminalTabControllers.get(tab.id)?.activeCwd() ?? null}
        launchSplit={(provider, sandbox) =>
          terminalTabControllers.get(tab.id)?.launchSplit(provider, sandbox)
        }
        canLaunch={() => {
          const pane = manager.current?.getActivePane()
          return Boolean(pane?.container.dataset.terminalId && !pane.container.dataset.exited)
        }}
        runCommand={(command) => terminalTabControllers.get(tab.id)?.run(command)}
        rearrangePanes={() => manager.current?.startRearrange()}
        canRearrange={() => (manager.current?.getPanes().length ?? 0) > 1}
        zoomed={() => manager.current?.isZoomed() ?? false}
      >
        <div
          ref={root}
          role="tabpanel"
          aria-label={tab.title}
          data-testid="terminal-tab-panel"
          className="min-h-0 flex-1 rounded-b-island"
          hidden={!active}
        />
      </TerminalContextMenu>
      {findPane ? (
        <TerminalFindBar
          key={findPane.id}
          pane={findPane}
          inputRef={findInput}
          onClose={() => {
            setFindPane(null)
            findPane.terminal.focus()
          }}
        />
      ) : null}
    </>
  )
}
