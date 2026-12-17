import { app } from 'electron'
import {
  AGENT_PROVIDERS,
  type AgentProfile,
  type AgentProvider,
  type SandboxKey
} from '../../shared/agent-api'
import {
  agentEnabled,
  DEFAULT_SETTINGS,
  type SettingKey,
  type Settings,
  type SettingsView
} from '../../shared/settings-api'
import {
  checkSettingValue,
  parseSettings,
  withSetting,
  type AgentProfileKey
} from './settings-document'
import { UserConfigFile } from './user-config-file'

type SettingsState = Pick<SettingsView, 'values' | 'customized' | 'editable'> & {
  unusableProfiles: AgentProfileKey[]
}

/** The user's settings.json, reloaded and pushed to windows whenever the file changes. */
class SettingsStore extends UserConfigFile<SettingsState, SettingsView> {
  constructor(dataDir: () => string) {
    super(
      {
        name: 'settings.json',
        initial: { values: DEFAULT_SETTINGS, customized: [], editable: true, unusableProfiles: [] },
        template: () => '{}\n',
        parse: (text, previous) => {
          const { problems, ...state } = parseSettings(text, previous.values)
          return { state, problems }
        },
        view: ({ values, customized, editable }, notice) => ({
          values,
          customized,
          editable,
          notice
        })
      },
      dataDir
    )
  }

  /**
   * The provider's launch profile. Every launch takes it from here: a profile settings.json sets
   * but that can't be used fails the launch, so the default program never stands in for the
   * user's own, which may be a sandbox wrapper. A harness turned off fails it too.
   */
  async agentProfile(provider: AgentProvider, sandbox?: SandboxKey): Promise<AgentProfile> {
    const { values } = await this.view()
    if (!agentEnabled(values, provider))
      throw new Error(
        `${AGENT_PROVIDERS[provider]} is turned off in Settings, so nothing is started.`
      )
    const key: AgentProfileKey = `agents.${provider}`
    if (this.state.unusableProfiles.includes(key))
      throw new Error(
        `The ${AGENT_PROVIDERS[provider]} launch profile in settings.json can't be used, so nothing is started. Fix it in Settings.`
      )
    if (sandbox) {
      if (this.state.unusableProfiles.includes('agents.sandboxes'))
        throw new Error('Fix the sandbox profiles in Settings before launching a sandbox.')
      const selected = values['agents.sandboxes'].find(
        (item) =>
          item.provider === provider && item.root === sandbox.root && item.name === sandbox.name
      )
      if (!selected)
        throw new Error('This sandbox is no longer configured. Check Settings → Sandboxes.')
      const { executable, args, env } = selected
      return { executable, args, env }
    }
    return values[key]
  }

  /** The settings in force at this moment, without waiting on a read: the defaults until the first. */
  valuesNow(): Settings {
    return this.state.values
  }

  /** False for a harness turned off in Settings: nothing of it is read or run. */
  async agentEnabled(provider: AgentProvider): Promise<boolean> {
    return agentEnabled((await this.view()).values, provider)
  }

  /** Writes one setting into settings.json (null resets it) and applies it right away. */
  update(key: SettingKey, value: unknown): Promise<void> {
    return this.rewrite((text, state) => {
      const checked = value === null ? null : checkSettingValue(key, value)
      if (!parseSettings(text, state.values).editable) {
        throw new Error(
          'settings.json has errors. Fix them in the file first (Open settings.json).'
        )
      }
      return withSetting(text, key, checked)
    })
  }
}

export const settingsStore = new SettingsStore(() => app.getPath('userData'))
