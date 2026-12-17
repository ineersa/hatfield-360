import { useState, type FormEvent } from 'react'
import {
  AGENT_PROVIDER_LIST,
  AGENT_PROVIDERS,
  type AgentProvider
} from '../../../../shared/agent-api'
import { Button } from '@/components/ui/button'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useWorktreeStore } from '@/state/worktree-store'
import { agentFolders } from '../../../../shared/project-repositories'
import { checkSandboxes, type AgentSandbox } from '../../../../shared/agent-sandboxes'
import { checkAgentProfile } from '../../../../shared/agent-profile'
import { isPlainObject } from '../../../../shared/plain-object'
import { useSettingsStore } from '@/state/settings-store'
import {
  CHAT_PROVIDERS,
  RESTORE_DELAY_RANGE,
  WORKERS_PER_LEAD_RANGE
} from '../../../../shared/settings-api'
import { NumberStepper } from './NumberStepper'
import { ResetButton } from './ResetButton'
import { SettingChoices } from './SettingChoices'

const inputClass =
  'type-body w-full rounded-component border border-separator bg-island px-2 py-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

/** The parsed JSON, or undefined when it isn't JSON. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function SandboxSettings({ provider }: { provider: AgentProvider }): React.JSX.Element {
  const label = AGENT_PROVIDERS[provider]
  const profiles = useSettingsStore((state) => state.values['agents.sandboxes'])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const folders = useWorkspaceStore((state) => state.workspace?.folders)
  const projects = useWorktreeStore((state) => state.projects)
  const [editing, setEditing] = useState<AgentSandbox | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = editing === 'new' ? null : editing
  const roots = new Set(
    (folders ?? []).flatMap(({ path }) => [path, ...agentFolders(projects[path])])
  )
  if (current) roots.add(current.root)

  function edit(next: typeof editing): void {
    setEditing(next)
    setError(null)
  }
  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const args = data.get('args')
    if (typeof args !== 'string') return
    const entry = {
      provider,
      name: data.get('name'),
      root: data.get('root'),
      executable: data.get('executable'),
      args: parsedJson(args),
      env: current?.env ?? {}
    }
    const next = profiles.filter((item) => item !== current)
    if (current && next.length === profiles.length) {
      setError('The sandbox list changed. Cancel and edit it again.')
      return
    }
    const checked = checkSandboxes([...next, entry])
    if ('problem' in checked) {
      setError(`Sandbox ${checked.problem}.`)
      return
    }
    if (await update('agents.sandboxes', checked.value)) edit(null)
  }
  return (
    <div className="flex flex-col gap-2">
      {profiles
        .filter((item) => item.provider === provider)
        .map((item) => (
          <div key={JSON.stringify([item.root, item.name])} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="type-body truncate">{item.name}</div>
              <div className="type-hint truncate" title={item.root}>
                {item.root}
              </div>
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={!editable || !!editing}
              aria-label={`Edit ${item.name}`}
              onClick={() => edit(item)}
            >
              Edit
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={!editable || !!editing}
              aria-label={`Remove ${item.name}`}
              onClick={() =>
                void update(
                  'agents.sandboxes',
                  profiles.filter((other) => other !== item)
                )
              }
            >
              Remove
            </Button>
          </div>
        ))}
      {editing ? (
        <form
          onSubmit={(event) => void save(event)}
          className="flex flex-col gap-2 border-l border-separator pl-3"
        >
          <label className="type-description">
            Project, repository or worktree
            <select
              required
              name="root"
              defaultValue={current?.root ?? ''}
              className={`${inputClass} h-control`}
            >
              <option value="" disabled>
                Choose a folder
              </option>
              {[...roots].map((path) => (
                <option key={path} value={path}>
                  {path}
                </option>
              ))}
            </select>
          </label>
          <label className="type-description">
            Sandbox name
            <input
              required
              name="name"
              defaultValue={current?.name}
              maxLength={64}
              className={`${inputClass} h-control`}
            />
          </label>
          <label className="type-description">
            Sandbox executable
            <input
              required
              name="executable"
              defaultValue={current?.executable}
              className={`${inputClass} h-control`}
            />
          </label>
          <label className="type-description">
            Sandbox arguments (JSON array)
            <input
              required
              name="args"
              defaultValue={JSON.stringify(current?.args ?? [])}
              className={`${inputClass} h-control`}
            />
          </label>
          <p className="type-hint">
            Replaces the {label} command. Project choices also appear in their repositories and
            worktrees. Sandboxes report status but don’t support messaging.{' '}
            {provider === 'claude'
              ? 'To restore conversations, the wrapper must forward --resume and the session ID to Claude.'
              : 'Reopening the workspace restores a plain shell.'}
          </p>
          {error && (
            <p role="alert" className="type-hint text-error">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!editable}>
              Save sandbox
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => edit(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          disabled={!editable}
          onClick={() => edit('new')}
        >
          Add {label} sandbox
        </Button>
      )}
    </div>
  )
}

function ProfileFields({ provider }: { provider: AgentProvider }): React.JSX.Element {
  const key = `agents.${provider}` as const
  const enabledKey = `agents.${provider}.enabled` as const
  const enabled = useSettingsStore((state) => state.values[enabledKey])
  const profile = useSettingsStore((state) => state.values[key])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  const [error, setError] = useState<string | null>(null)
  const label = AGENT_PROVIDERS[provider]

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const executable = data.get('executable')
    const rawArgs = data.get('args')
    const rawEnv = data.get('env')
    if (typeof executable !== 'string' || typeof rawArgs !== 'string' || typeof rawEnv !== 'string')
      return
    const args = parsedJson(rawArgs)
    if (
      !Array.isArray(args) ||
      !args.every((value: unknown): value is string => typeof value === 'string')
    ) {
      setError('Arguments must be a JSON array of strings, for example ["--flag"].')
      return
    }
    const env = rawEnv.trim() === '' ? {} : parsedJson(rawEnv)
    if (!isPlainObject(env)) {
      setError('Environment must be a JSON object of strings, for example {"FOO": "bar"}.')
      return
    }
    const checked = checkAgentProfile({ executable, args, env })
    if (!('value' in checked) || checked.problem !== undefined) {
      setError(`${label} ${checked.problem}.`)
      return
    }
    setError((await update(key, checked.value)) ? null : 'Could not save this launch profile.')
  }

  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex items-center gap-2">
        <label className="flex flex-1 cursor-pointer items-center gap-3 has-disabled:cursor-default has-disabled:opacity-50">
          <input
            type="checkbox"
            aria-label={`Use ${label}`}
            checked={enabled}
            disabled={!editable}
            onChange={(event) => void update(enabledKey, event.target.checked)}
            className="size-4 shrink-0 accent-primary"
          />
          <h3 className="type-section-title">{label}</h3>
        </label>
        <ResetButton settingKey={enabledKey} label={`Use ${label}`} />
      </div>
      {enabled ? (
        <form
          key={JSON.stringify(profile)}
          onSubmit={(event) => void save(event)}
          className="flex flex-col gap-2"
        >
          <label className="type-description">
            {label} executable
            <input
              name="executable"
              defaultValue={profile.executable}
              required
              disabled={!editable}
              className={`${inputClass} h-control`}
            />
          </label>
          <label className="type-description">
            {label} arguments (JSON array)
            <input
              name="args"
              defaultValue={JSON.stringify(profile.args)}
              required
              disabled={!editable}
              className={`${inputClass} h-control`}
            />
          </label>
          <label className="type-description">
            {label} environment (JSON object)
            <input
              name="env"
              defaultValue={JSON.stringify(profile.env)}
              disabled={!editable}
              className={`${inputClass} h-control`}
            />
          </label>
          {error && (
            <p role="alert" className="type-hint text-error">
              {error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={!editable}
              className="type-button h-control rounded-button bg-primary px-3 text-primary-foreground hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
            >
              Save {label} profile
            </button>
            <ResetButton settingKey={key} label={`${label} launch profile`} />
          </div>
        </form>
      ) : (
        <p className="type-hint">
          {label} is off: the app doesn&apos;t start it, read its sessions or offer it.
        </p>
      )}
      {enabled && <SandboxSettings provider={provider} />}
    </div>
  )
}

export function AgentLaunchSettings(): React.JSX.Element {
  const workers = useSettingsStore((state) => state.values['agents.workersPerLead'])
  const restoreDelay = useSettingsStore(
    (state) => state.values['agents.hatfieldRestoreDelaySeconds']
  )
  const hatfield = useSettingsStore((state) => state.values['agents.hatfield.enabled'])
  const editable = useSettingsStore((state) => state.editable)
  const update = useSettingsStore((state) => state.update)
  return (
    <section className="py-4" aria-label="Agent launch profiles">
      <h2 className="type-section-title">Agent launch profiles</h2>
      <p className="type-description">
        The executable is one program: a name on your shell&apos;s PATH or a path. Put a
        wrapper&apos;s program here and the rest in Arguments, for example caffeinate with
        [&quot;-i&quot;, &quot;claude&quot;]. Relative paths with a separator start from the launch
        folder. Arguments are passed literally, not interpreted as shell source, except that a
        leading ~/ means your home folder. Environment adds variables to the agent&apos;s
        environment. Turn off an agent you don&apos;t have: the app then never starts it, reads its
        sessions or offers it. A model or reasoning option (--model, --effort, --reasoning)
        isn&apos;t accepted: it would replace each resumed conversation&apos;s own choice. On
        Windows, use a native .exe, not a command or PowerShell shim.
      </p>
      {AGENT_PROVIDER_LIST.map((provider) => (
        <ProfileFields key={provider} provider={provider} />
      ))}
      <p className="type-hint">
        Commit messages and the workspace chat on Claude Code run Claude Code from its profile, with
        its arguments and environment, and its own login: API keys in the environment are not used.
        On Hatfield they run its profile with acp --temporary.
      </p>
      <div className="pt-3">
        <SettingChoices
          settingKey="chat.provider"
          label="Workspace chat agent"
          choices={CHAT_PROVIDERS}
        />
      </div>
      <p className="type-hint">
        A new chat (New Chat) runs on this agent, from its profile above; a running chat keeps its
        agent. Hatfield runs as hatfield acp --temporary, so nothing of the chat is kept. It has its
        own tools and asks for approvals; it gets no playbook tool, and only the prompt keeps its
        workspace map turn from changing files.
      </p>
      <div className="flex items-center gap-2 pt-3">
        <span className="type-description">Workers per lead</span>
        <NumberStepper
          label="Workers per lead"
          value={workers}
          range={WORKERS_PER_LEAD_RANGE}
          disabled={!editable}
          onChange={(next) => void update('agents.workersPerLead', next)}
        />
        <ResetButton settingKey="agents.workersPerLead" label="Workers per lead" />
      </div>
      <p className="type-hint">
        An agent you started can start other agents (workers) in this workspace&apos;s folders, with
        these profiles, and gets their results. This is how many it may have open at once; 0 turns
        workers off.
      </p>
      {hatfield && (
        <>
          <div className="flex items-center gap-2 pt-3">
            <span className="type-description">Hatfield restore delay (seconds)</span>
            <NumberStepper
              label="Hatfield restore delay (seconds)"
              value={restoreDelay}
              range={RESTORE_DELAY_RANGE}
              disabled={!editable}
              onChange={(next) => void update('agents.hatfieldRestoreDelaySeconds', next)}
            />
            <ResetButton
              settingKey="agents.hatfieldRestoreDelaySeconds"
              label="Hatfield restore delay"
            />
          </div>
          <p className="type-hint">
            After a restart, restored Hatfield sessions start one at a time, this far apart, so they
            don&apos;t all load the machine at once. The active tab&apos;s start first; 0 starts
            them back to back.
          </p>
        </>
      )}
    </section>
  )
}
