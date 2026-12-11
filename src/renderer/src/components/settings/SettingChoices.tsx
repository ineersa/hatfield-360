import { useId } from 'react'
import { useSettingsStore } from '@/state/settings-store'
import type { SettingKey } from '../../../../shared/settings-api'
import { ResetButton } from './ResetButton'

const CHOICE =
  'relative flex h-control cursor-pointer items-center rounded-component border border-input-border px-3 has-checked:border-primary has-checked:bg-selection has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-50'

/** One choice of a setting, as a row of radio buttons. */
export function SettingChoices({
  settingKey,
  label,
  choices,
  checked
}: {
  settingKey:
    | 'chat.provider'
    | 'git.commitMessage.provider'
    | 'git.commitMessage.model'
    | 'git.commitMessage.effort'
    | 'git.commitMessage.hatfield.model'
    | 'git.commitMessage.hatfield.effort'
  label: string
  choices: readonly { value: string; name: string }[]
  /** The choice shown as taken when it isn't the saved value, such as the default a saved value falls back to. */
  checked?: string
}): React.JSX.Element {
  const saved = useSettingsStore((state) => state.values[settingKey])
  const current = checked ?? saved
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
          {choices.map(({ value, name }) => (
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
            </label>
          ))}
        </div>
        <ResetButton settingKey={settingKey satisfies SettingKey} label={label} />
      </div>
    </div>
  )
}
