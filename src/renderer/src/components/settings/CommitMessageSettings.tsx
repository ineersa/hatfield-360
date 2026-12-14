import { mainErrorMessage } from '@/lib/main-error-message'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { useSettingsStore } from '@/state/settings-store'
import {
  COMMIT_MESSAGE_EFFORTS,
  COMMIT_MESSAGE_INSTRUCTIONS_LIMIT,
  COMMIT_MESSAGE_MODELS,
  COMMIT_MESSAGE_PROVIDERS
} from '../../../../shared/settings-api'
import type { HatfieldOptionsOutcome } from '../../../../shared/commit-message-api'
import { ConfigPicker } from '@/components/chat/ConfigPicker'
import { ResetButton } from './ResetButton'
import { SettingChoices as Choices } from './SettingChoices'

// The dropdown can't hold an empty value, which stands for the agent's own default.
const EMPTY = '(default)'

const HATFIELD_DEFAULT = { value: '', name: 'Hatfield default' }

/** A commit-message model or effort setting as the chat's dropdown. */
function SettingPicker({
  settingKey,
  label,
  choices,
  shown
}: {
  settingKey:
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
    <div className="flex flex-col gap-1">
      <span className="type-description">{label}</span>
      <div className="flex items-center gap-2">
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

/** Hatfield's own models and efforts, read from a short Hatfield session, again when the model changes. */
function HatfieldChoices(): React.JSX.Element {
  const model = useSettingsStore((state) => state.values['git.commitMessage.hatfield.model'])
  const effort = useSettingsStore((state) => state.values['git.commitMessage.hatfield.effort'])
  // Read again when the Hatfield profile changes too: another Hatfield may offer other models.
  const profile = useSettingsStore((state) => JSON.stringify(state.values['agents.hatfield']))
  const request = JSON.stringify([model, profile])
  const [read, setRead] = useState<{ request: string; outcome: HatfieldOptionsOutcome } | null>(
    null
  )
  useEffect(() => {
    let current = true
    void window.desktop
      .hatfieldCommitMessageOptions(model)
      .catch((error: unknown): HatfieldOptionsOutcome => ({
        ok: false,
        error: mainErrorMessage(error)
      }))
      .then((outcome) => {
        if (current) setRead({ request, outcome })
      })
    return () => {
      current = false
    }
  }, [model, request])
  const outcome = read?.outcome ?? null
  // Still reading for the model now chosen: the last list stays up, its efforts aren't this model's.
  const reading = read?.request !== request
  const offered = (id: 'model' | 'effort') =>
    outcome?.ok === true ? (outcome.options.find((option) => option.id === id)?.options ?? []) : []
  const efforts = offered('effort')
  // A saved effort this model doesn't offer is not sent: Hatfield's default is used.
  const effortGone =
    !reading &&
    outcome?.ok === true &&
    effort !== '' &&
    !efforts.some((each) => each.value === effort)
  return (
    <>
      <SettingPicker
        settingKey="git.commitMessage.hatfield.model"
        label="Model"
        choices={[HATFIELD_DEFAULT, ...offered('model')]}
      />
      <SettingPicker
        settingKey="git.commitMessage.hatfield.effort"
        label="Effort"
        choices={[HATFIELD_DEFAULT, ...efforts]}
        {...(effortGone ? { shown: '' } : {})}
      />
      {outcome === null || reading ? (
        <p className="type-hint">Reading Hatfield's models…</p>
      ) : outcome.ok ? (
        effortGone ? (
          <p className="type-hint">
            This model doesn't offer the effort “{effort}”, so Hatfield's default is used.
          </p>
        ) : null
      ) : (
        <p role="alert" className="type-hint text-error">
          Hatfield's models couldn't be read: {outcome.error}
        </p>
      )}
    </>
  )
}

/** How Generate in the Commit panel writes a message: Claude Code's model and effort, and the user's rules. */
export function CommitMessageSettings(): React.JSX.Element {
  const instructions = useSettingsStore((state) => state.values['git.commitMessage.instructions'])
  const provider = useSettingsStore((state) => state.values['git.commitMessage.provider'])
  // Main's own value: the read would be refused while the switch is still being saved.
  const hatfield = useSettingsStore((state) => state.agentsInMain.split(',').includes('hatfield'))
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const [error, setError] = useState<string | null>(null)
  const headingId = useId()

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const next = new FormData(event.currentTarget).get('instructions')
    if (typeof next !== 'string') return
    const saved = await update('git.commitMessage.instructions', next.trim())
    setError(saved ? null : `Keep the rules under ${COMMIT_MESSAGE_INSTRUCTIONS_LIMIT} characters.`)
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 py-4">
      <div>
        <h3 id={headingId} className="type-section-title">
          Commit messages
        </h3>
        <p className="type-description">
          Generate in the Commit panel starts the agent, run from its profile in Agent launch
          profiles, asks it for a message and stops it. It sees the checked files’ names and line
          counts and follows the style of recent commits. Claude Code reads a file’s diff only when
          it needs to; Hatfield gets the diffs in its prompt and may only read files.
        </p>
      </div>
      <Choices
        settingKey="git.commitMessage.provider"
        label="Agent"
        choices={COMMIT_MESSAGE_PROVIDERS}
      />
      {provider === 'hatfield' ? (
        // Its models are read from a Hatfield session, which a harness turned off never starts.
        hatfield ? (
          <HatfieldChoices />
        ) : null
      ) : (
        <>
          <SettingPicker
            settingKey="git.commitMessage.model"
            label="Model"
            choices={COMMIT_MESSAGE_MODELS}
          />
          <SettingPicker
            settingKey="git.commitMessage.effort"
            label="Effort"
            choices={COMMIT_MESSAGE_EFFORTS}
          />
        </>
      )}
      <form
        key={instructions}
        onSubmit={(event) => void save(event)}
        className="flex flex-col gap-2"
      >
        <label className="type-description">
          Your rules for commit messages (optional)
          <span className="flex items-start gap-2">
            <textarea
              name="instructions"
              rows={4}
              defaultValue={instructions}
              maxLength={COMMIT_MESSAGE_INSTRUCTIONS_LIMIT}
              placeholder="For example: use Conventional Commits; no body for small changes."
              spellCheck={false}
              disabled={!editable}
              className="type-body w-full resize-y rounded-component border border-input-border bg-input px-2 py-1 text-input-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
            <ResetButton settingKey="git.commitMessage.instructions" label="Commit message rules" />
          </span>
        </label>
        {error && (
          <p role="alert" className="type-hint text-error">
            {error}
          </p>
        )}
        <div>
          <button
            type="submit"
            disabled={!editable}
            className="type-button h-control rounded-button bg-primary px-3 text-primary-foreground hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
          >
            Save rules
          </button>
        </div>
      </form>
    </section>
  )
}
