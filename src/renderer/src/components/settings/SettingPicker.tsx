import { ConfigPicker } from '@/components/chat/ConfigPicker'
import { useSettingsStore } from '@/state/settings-store'
import { ResetButton } from './ResetButton'

// The dropdown can't hold an empty value, which stands for the agent's own default.
const EMPTY = '(default)'

/** Hatfield's saved choice when its own default is used. */
export const HATFIELD_DEFAULT = { value: '', name: 'Hatfield default' }

/** A model or effort setting as the chat's dropdown. */
export function SettingPicker({
  settingKey,
  label,
  choices,
  shown
}: {
  settingKey:
    | 'chat.model'
    | 'chat.effort'
    | 'chat.hatfield.model'
    | 'chat.hatfield.effort'
    | 'git.commitMessage.model'
    | 'git.commitMessage.effort'
    | 'git.commitMessage.hatfield.model'
    | 'git.commitMessage.hatfield.effort'
  label: string
  choices: readonly { value: string; name: string }[]
  /** The value shown when it isn't the saved one, such as the default a saved value falls back to. */
  shown?: string
}): React.JSX.Element {
  const saved = useSettingsStore((state) => state.values[settingKey])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const current = shown ?? saved
  // A saved value missing from the list, such as while Hatfield's are read, still shows as itself.
  const listed = choices.some((choice) => choice.value === current)
    ? choices
    : [...choices, { value: current, name: current }]
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="type-description">{label}</span>
      <div className="flex min-w-0 items-center gap-2">
        <ConfigPicker
          label={label}
          value={current === '' ? EMPTY : current}
          choices={listed.map((choice) =>
            choice.value === '' ? { ...choice, value: EMPTY } : choice
          )}
          disabled={!editable}
          onChange={(value) => void update(settingKey, value === EMPTY ? '' : value)}
        />
        <ResetButton settingKey={settingKey} label={label} />
      </div>
    </div>
  )
}
