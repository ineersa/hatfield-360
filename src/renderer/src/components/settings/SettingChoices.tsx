import { useId } from 'react'
import { useSettingsStore } from '@/state/settings-store'
import { AGENT_PROVIDERS } from '../../../../shared/agent-api'
import { agentEnabled, type SettingKey, type Settings } from '../../../../shared/settings-api'
import { ResetButton } from './ResetButton'

const CHOICE =
  'relative flex h-control cursor-pointer items-center rounded-component border border-input-border px-3 has-checked:border-primary has-checked:bg-selection has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-50'

/** Which agent a feature runs on, as a row of radio buttons: only harnesses turned on are offered. */
export function SettingChoices<K extends 'chat.provider' | 'git.commitMessage.provider'>({
  settingKey,
  label,
  choices
}: {
  settingKey: K
  label: string
  choices: readonly { value: Settings[K]; name: string }[]
}): React.JSX.Element {
  const current = useSettingsStore((state) => state.values[settingKey])
  const values = useSettingsStore((state) => state.values)
  // The saved agent stays listed when its harness is off, so the page shows what is in force.
  const offered = choices.filter(({ value }) => value === current || agentEnabled(values, value))
  const currentOff = !agentEnabled(values, current)
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const labelId = useId()
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="type-description">
        {label}
      </span>
      <div className="flex items-center gap-2">
        <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-2">
          {offered.map(({ value, name }) => (
            <label key={value} className={CHOICE}>
              <input
                type="radio"
                name={settingKey}
                value={value}
                checked={current === value}
                disabled={!editable}
                onChange={() => void update(settingKey, value)}
                className="sr-only"
              />
              {name}
              {value === current && currentOff ? ' (off)' : ''}
            </label>
          ))}
        </div>
        <ResetButton settingKey={settingKey satisfies SettingKey} label={label} />
      </div>
      {currentOff && (
        <p role="alert" className="type-hint text-error">
          {AGENT_PROVIDERS[current]} is turned off in Agent launch profiles, so this can&apos;t run.
          Choose another agent or turn it on.
        </p>
      )}
    </div>
  )
}
