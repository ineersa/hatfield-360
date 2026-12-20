import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { followNotice, notify } from '@/state/notification-store'
import { AGENT_PROVIDER_LIST, type AgentProvider } from '../../../shared/agent-api'
import {
  agentEnabled,
  DEFAULT_SETTINGS,
  type SettingKey,
  type Settings,
  type SettingsView
} from '../../../shared/settings-api'

type SettingsState = {
  /** Defaults until main answers, so the UI never waits on settings. */
  values: Settings
  /** True once main has answered; until then `values` are the defaults, not the user's settings. */
  loaded: boolean
  customized: SettingKey[]
  editable: boolean
  /** Main's own settings, without a change it hasn't saved yet: set only by main's answers. */
  saved: Settings
  /** The harnesses on in main's own settings, which Recent is read with: set only by main's answers. */
  agentsInMain: string
  /** Loads settings and follows every save of settings.json; returns the unsubscribe. */
  connect: () => () => void
  /** null resets the setting to its default. Resolves to whether main saved it. */
  update: <K extends SettingKey>(key: K, value: Settings[K] | null) => Promise<boolean>
  /** Puts every setting back to its default; stops at the first one main refuses. */
  resetAll: () => Promise<void>
  openFile: () => Promise<void>
}

/**
 * Settings whose change navigates and clears what a view held, or restarts a language server: shown
 * only once main has saved them, so a change it refuses leaves everything as it was.
 */
const CONFIRMED_FIRST: readonly SettingKey[] = [
  'tasks.enabled',
  'github.enabled',
  'languageServers.php.server'
]

const failed = (error: unknown): void => {
  notify({ severity: 'error', title: 'Settings', body: mainErrorMessage(error) })
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  // Problems in settings.json: the app keeps the values it could use, so they are warnings.
  const showNotice = followNotice((body) => ({
    severity: 'warning',
    title: 'Settings',
    body,
    action: { label: 'Open settings.json', run: () => void get().openFile() }
  }))
  const apply = ({ values, customized, editable, notice }: SettingsView): void => {
    set({
      values,
      saved: values,
      loaded: true,
      customized,
      editable,
      agentsInMain: AGENT_PROVIDER_LIST.filter((provider) => agentEnabled(values, provider)).join()
    })
    showNotice(notice)
  }
  return {
    values: DEFAULT_SETTINGS,
    saved: DEFAULT_SETTINGS,
    loaded: false,
    customized: [],
    editable: true,
    agentsInMain: AGENT_PROVIDER_LIST.join(),
    connect: () => {
      const unsubscribe = window.desktop.subscribeSettings(apply)
      window.desktop.getSettings().then(apply, failed)
      return unsubscribe
    },
    update: async (key, value) => {
      // Shown at once; main's answer (checked, clamped) replaces it, or a failure puts the old value back.
      const previous = get().values
      const optimistic = value !== null && !CONFIRMED_FIRST.includes(key)
      if (optimistic) set({ values: { ...previous, [key]: value } })
      try {
        await window.desktop.updateSetting(key, value)
        return true
      } catch (error) {
        // Only this key goes back, and only if nothing (another update, main) changed it since.
        if (optimistic)
          set((state) =>
            state.values[key] === value ? { values: { ...state.values, [key]: previous[key] } } : {}
          )
        failed(error)
        return false
      }
    },
    resetAll: async () => {
      for (const key of get().customized) {
        if (!(await get().update(key, null))) return
      }
    },
    openFile: () => window.desktop.openSettingsFile().catch(failed)
  }
})

type PhpServerState = Pick<SettingsState, 'loaded' | 'values'>

/**
 * Whether the PHP server in main's settings is news to the page: they are read for the first time
 * (also at last, after the first read failed) or the choice changed.
 */
export const phpServerChanged = (state: PhpServerState, previous: PhpServerState): boolean =>
  state.loaded &&
  (!previous.loaded ||
    state.values['languageServers.php.server'] !== previous.values['languageServers.php.server'])

/** The harnesses turned on in Settings, in the order menus list them. */
export function useEnabledAgentProviders(): AgentProvider[] {
  const values = useSettingsStore((state) => state.values)
  return AGENT_PROVIDER_LIST.filter((provider) => agentEnabled(values, provider))
}
