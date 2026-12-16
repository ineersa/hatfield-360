import { create } from 'zustand'
import { useSettingsStore } from '@/state/settings-store'
import type { Settings } from '../../../shared/settings-api'
import {
  DEFAULT_SHELL_LAYOUT,
  viewEnabled,
  viewSwitchable,
  type ShellLayout,
  type ShellViewId,
  SIDE_PANEL_WIDTH_RANGE,
  COMMIT_MESSAGE_HEIGHT_RANGE,
  type SidePanelLayout
} from '../../../shared/shell-layout-api'

export const SIDE_PANEL_MIN_WIDTH = SIDE_PANEL_WIDTH_RANGE.min
export const COMMIT_MESSAGE_MIN_HEIGHT = COMMIT_MESSAGE_HEIGHT_RANGE.min

type ShellLayoutState = {
  activeView: ShellViewId
  panels: Record<ShellViewId, SidePanelLayout>
  notificationsWidth: number
  chatWidth: number
  commitMessageHeight: number
  /** The saved layout has been applied; the shell waits for it so it doesn't jump after the first paint. */
  loaded: boolean
  /** The Settings page covers the main area until it is closed or a view is chosen. */
  settingsOpen: boolean
  /** Restores the layout saved last time and saves every later change; returns the unsubscribe. */
  connect: () => () => void
  openSettings: () => void
  closeSettings: () => void
  showAgents: () => void
  /** Shows the Files view, where editor tabs are, leaving Settings. */
  showFiles: () => void
  showGit: () => void
  /** Activating the current view toggles its side panel, like JetBrains tool window buttons. */
  activateView: (view: ShellViewId) => void
  /** Shows the view with its side panel open, whatever was shown before. */
  showPanel: (view: ShellViewId) => void
  hidePanel: (view: ShellViewId) => void
  /** Settings turned the view off: Agents shows in its place, every panel as it was. */
  leaveView: (view: ShellViewId) => void
  setPanelWidth: (view: ShellViewId, width: number) => void
  setNotificationsWidth: (width: number) => void
  setChatWidth: (width: number) => void
  setCommitMessageHeight: (height: number) => void
}

const clamp = (value: number, range: { min: number; max: number }): number =>
  Math.round(Math.min(range.max, Math.max(range.min, value)))
const clampWidth = (width: number): number => clamp(width, SIDE_PANEL_WIDTH_RANGE)

const savedPart = ({
  activeView,
  panels,
  notificationsWidth,
  chatWidth,
  commitMessageHeight
}: ShellLayout): ShellLayout => ({
  activeView,
  panels,
  notificationsWidth,
  chatWidth,
  commitMessageHeight
})

const saveLayout = (state: ShellLayout): void => {
  window.desktop.saveShellLayout(savedPart(state)).catch((error: unknown) => {
    console.error('Saving the layout failed:', error)
  })
}

export const useShellLayoutStore = create<ShellLayoutState>((set, get) => ({
  ...DEFAULT_SHELL_LAYOUT,
  loaded: false,
  settingsOpen: false,
  connect: () => {
    let connected = true
    let unsubscribe: (() => void) | null = null
    let restored: ShellViewId | null = null
    const follow = (): void => {
      // Main batches the writes, so every change can go straight there and survives a quick quit.
      unsubscribe = useShellLayoutStore.subscribe((state, previous) => {
        if (
          state.activeView === previous.activeView &&
          state.panels === previous.panels &&
          state.notificationsWidth === previous.notificationsWidth &&
          state.chatWidth === previous.chatWidth &&
          state.commitMessageHeight === previous.commitMessageHeight
        )
          return
        saveLayout(state)
      })
    }
    window.desktop
      .getShellLayout()
      .then((layout) => {
        if (!connected) return
        restored = layout.activeView
        set({ ...savedPart(layout), loaded: true })
      })
      .catch((error: unknown) => {
        console.error('Loading the saved layout failed:', error)
        if (connected) set({ loaded: true })
      })
      .finally(() => {
        if (!connected || !get().loaded) return
        follow()
        // A view left as the layout loaded, being turned off in Settings, stays left.
        if (restored !== null && get().activeView !== restored) saveLayout(get())
      })
    return () => {
      connected = false
      unsubscribe?.()
    }
  },
  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  showAgents: () => set({ activeView: 'agents', settingsOpen: false }),
  showFiles: () => set({ activeView: 'files', settingsOpen: false }),
  showGit: () => set({ activeView: 'git', settingsOpen: false }),
  activateView: (view) => {
    set((state) => {
      // Leaving Settings shows the chosen view as it was, without toggling its panel.
      if (state.settingsOpen) return { settingsOpen: false, activeView: view }
      if (state.activeView !== view) {
        return { activeView: view }
      }
      const panel = state.panels[view]
      return { panels: { ...state.panels, [view]: { ...panel, collapsed: !panel.collapsed } } }
    })
  },
  showPanel: (view) =>
    set((state) => ({
      settingsOpen: false,
      activeView: view,
      panels: { ...state.panels, [view]: { ...state.panels[view], collapsed: false } }
    })),
  hidePanel: (view) =>
    set((state) => ({
      panels: { ...state.panels, [view]: { ...state.panels[view], collapsed: true } }
    })),
  leaveView: (view) => {
    // Nothing changes for another view: its subscribers hear nothing.
    if (get().activeView === view) set({ activeView: 'agents' })
  },
  setPanelWidth: (view, width) => {
    set((state) => ({
      panels: { ...state.panels, [view]: { ...state.panels[view], width: clampWidth(width) } }
    }))
  },
  setNotificationsWidth: (width) => set({ notificationsWidth: clampWidth(width) }),
  setChatWidth: (width) => set({ chatWidth: clampWidth(width) }),
  setCommitMessageHeight: (height) =>
    set({ commitMessageHeight: clamp(height, COMMIT_MESSAGE_HEIGHT_RANGE) })
}))

/** The view the editor tabs show in is on screen (Files or Search), without Settings over it. */
export function editorViewShown(): boolean {
  const { activeView, settingsOpen } = useShellLayoutStore.getState()
  return !settingsOpen && (activeView === 'files' || activeView === 'search')
}

/** Whether the view may show: one Settings can turn off only once the user's settings say it is on. */
export const viewAvailable = (view: ShellViewId, loaded: boolean, values: Settings): boolean =>
  (loaded || !viewSwitchable(view)) && viewEnabled(values, view)

/** The view on screen: Agents stands in for one that isn't available. */
export function useShownView(): ShellViewId {
  const activeView = useShellLayoutStore((state) => state.activeView)
  const available = useSettingsStore((state) =>
    viewAvailable(activeView, state.loaded, state.values)
  )
  return available ? activeView : 'agents'
}

/** {@link useShownView} outside React. */
export function shownView(): ShellViewId {
  const { activeView } = useShellLayoutStore.getState()
  const { loaded, values } = useSettingsStore.getState()
  return viewAvailable(activeView, loaded, values) ? activeView : 'agents'
}
