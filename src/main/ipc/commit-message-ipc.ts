import { app } from 'electron'
import type { AgentProfile } from '../../shared/agent-api'
import type { ChatConfigOption } from '../../shared/chat-agent-api'
import {
  COMMIT_MESSAGE_CHANNELS,
  type CommitMessageOutcome,
  type HatfieldOptionsOutcome
} from '../../shared/commit-message-api'
import { isPlainObject } from '../../shared/plain-object'
import {
  agentEnabled,
  CHAT_PROVIDERS,
  type CommitMessageProvider,
  type Settings
} from '../../shared/settings-api'
import { agentsStopped } from '../chat/acp-agent-process'
import { agentConfigOptions, runOneTurn, TurnRefused } from '../chat/one-turn-agent'
import {
  type ChatAgentCommand,
  claudeAgentCommand,
  hatfieldAgentCommand
} from '../chat/chat-agent-launch'
import {
  commitMessageContext,
  commitMessagePrompt,
  contextDiffs,
  contextFileDiff,
  replyMessage
} from '../git/commit-message-context'
import { fileRoots } from '../files/file-roots'
import { checkSettingValue } from '../settings/settings-document'
import { settingsStore } from '../settings/settings-store'
import { workingTree } from './source-control-ipc'
import { handleTrusted } from './trusted-ipc'

/** The generation each window is running, by its webContents id: only that window may stop it. */
const running = new Map<number, AbortController>()
/** Each window's reads of an agent's options, one for each of its settings sections. */
const probes = new Map<string, { provider: CommitMessageProvider; controller: AbortController }>()
/** Generations and reads not yet answered: a stopped one stops its agent before it answers. */
const answering = new Set<Promise<unknown>>()
/**
 * Set when quitting begins: a request arriving from then on would start an agent that nothing
 * stops.
 */
let quitting = false

function answered<T>(answer: Promise<T>): Promise<T> {
  answering.add(answer)
  const drop = (): void => {
    answering.delete(answer)
  }
  answer.then(drop, drop)
  return answer
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Each provider's ACP agent command, from its launch profile in Settings. */
const LAUNCHES: Record<
  CommitMessageProvider,
  (
    profile: AgentProfile,
    cwd: string,
    unsetEnv?: readonly string[]
  ) => Promise<ChatAgentCommand> | ChatAgentCommand
> = {
  claude: (profile, cwd, unsetEnv) =>
    claudeAgentCommand(profile, cwd, app.getVersion(), app.getPath('userData'), unsetEnv),
  // Hatfield can't be offered the file_diff tool; read only keeps Hatfields older than `--tools=none`.
  hatfield: (profile, cwd, unsetEnv) =>
    hatfieldAgentCommand(profile, cwd, app.getVersion(), undefined, ['--tools=read'], unsetEnv)
}

/** Each provider's own model and effort settings: neither is ever sent the other's ids. */
const CHOICES = {
  claude: { model: 'git.commitMessage.model', effort: 'git.commitMessage.effort' },
  hatfield: {
    model: 'git.commitMessage.hatfield.model',
    effort: 'git.commitMessage.hatfield.effort'
  }
} as const satisfies Record<
  CommitMessageProvider,
  { model: keyof Settings; effort: keyof Settings }
>

/** The chosen provider's agent command, started in the repository it writes for. */
async function agentCommand(
  values: Settings,
  cwd: string
): Promise<{ command: ChatAgentCommand; cwd: string }> {
  const provider = values['git.commitMessage.provider']
  return { command: await LAUNCHES[provider](await settingsStore.agentProfile(provider), cwd), cwd }
}

/** What went wrong, with how to fix a missing Claude Code login. */
function failure(error: unknown, provider: CommitMessageProvider): CommitMessageOutcome {
  const text = message(error)
  const hint =
    provider === 'claude' &&
    /\b(authenticat\w*|unauthori[sz]ed|not logged in|log ?in|\/login|credentials?|401)\b/i.test(
      text
    )
      ? '\n\nLog in to Claude Code: run `claude` in a terminal and use /login, then generate again.'
      : ''
  return { ok: false, output: `${text}${hint}` }
}

async function generate(
  sender: Electron.WebContents,
  request: unknown
): Promise<CommitMessageOutcome> {
  const cancelled: CommitMessageOutcome = { ok: false, output: '', cancelled: true }
  if (quitting) return cancelled
  if (!isPlainObject(request) || typeof request.amend !== 'boolean')
    throw new Error('Invalid commit message request.')
  // Registered before anything is read, so a Stop that comes while git runs is not lost.
  const controller = new AbortController()
  running.get(sender.id)?.abort()
  running.set(sender.id, controller)
  let provider: CommitMessageProvider = 'claude'
  try {
    const { root } = await workingTree(request.root)
    const context = await commitMessageContext(root, {
      paths: request.paths,
      amend: request.amend
    })
    if (controller.signal.aborted) return cancelled
    if (context.files.length === 0 && context.amended === null)
      return { ok: false, output: 'The checked files have no changes to describe.' }
    const { values } = await settingsStore.view()
    provider = values['git.commitMessage.provider']
    const command = await agentCommand(values, root)
    const prompt = commitMessagePrompt(context, values['git.commitMessage.instructions'])
    const withDiffs =
      provider === 'hatfield'
        ? `${prompt}\n\n${await contextDiffs(root, context, controller.signal)}`
        : prompt
    if (controller.signal.aborted) return cancelled
    const reply = await runOneTurn(
      command,
      {
        purpose: 'commit-message',
        provider,
        prompt: withDiffs,
        model: values[CHOICES[provider].model],
        effort: values[CHOICES[provider].effort],
        diff: (path) => contextFileDiff(root, context, path)
      },
      controller.signal
    )
    if (reply.stopReason === 'cancelled' || controller.signal.aborted) return cancelled
    const text = replyMessage(reply.text)
    if (reply.stopReason !== 'end_turn')
      return { ok: false, output: `The agent stopped (${reply.stopReason}) before it finished.` }
    return text === ''
      ? { ok: false, output: 'The agent answered without a message. Try again.' }
      : { ok: true, message: text }
  } catch (error) {
    return controller.signal.aborted ? cancelled : failure(error, provider)
  } finally {
    if (running.get(sender.id) === controller) running.delete(sender.id)
  }
}

/**
 * The agent's choices, from a session in the folder the workspace chat starts in: a sandboxed
 * profile may run nowhere else. A newer read for the same section of the window replaces its last
 * one; turning the agent off stops it, and so does `limit`. With a `refusal` for its launch profile
 * nothing is started.
 */
export function readAgentOptions(
  sender: Electron.WebContents,
  section: 'chat' | 'commit-message',
  provider: CommitMessageProvider,
  model: string,
  {
    refusal,
    unsetEnv,
    limit
  }: {
    refusal?: (profile: AgentProfile) => string | null
    /** Variables the agent must not get. */
    unsetEnv?: readonly string[]
    limit?: AbortSignal
  } = {}
): Promise<{ options: ChatConfigOption[]; offered: boolean }> {
  const key = `${section}:${sender.id}`
  const probe = { provider, controller: new AbortController() }
  const read = async (): Promise<{ options: ChatConfigOption[]; offered: boolean }> => {
    if (quitting) throw new TurnRefused('The app is quitting.')
    probes.get(key)?.controller.abort()
    probes.set(key, probe)
    try {
      const cwd = (await fileRoots.current())[0]?.path
      if (cwd === undefined) {
        const name = CHAT_PROVIDERS.find(({ value }) => value === provider)?.name ?? provider
        throw new TurnRefused(`Add a folder to the workspace to read ${name}'s models.`)
      }
      const profile = await settingsStore.agentProfile(provider)
      const refused = refusal?.(profile) ?? null
      if (refused !== null) throw new TurnRefused(refused)
      const command = await LAUNCHES[provider](profile, cwd, unsetEnv)
      const { signal } = probe.controller
      return await agentConfigOptions(
        { command, cwd },
        provider,
        model,
        limit ? AbortSignal.any([signal, limit]) : signal
      )
    } finally {
      if (probes.get(key) === probe) probes.delete(key)
    }
  }
  return answered(read())
}

async function hatfieldOptions(
  sender: Electron.WebContents,
  requested: unknown
): Promise<HatfieldOptionsOutcome> {
  try {
    const model = checkSettingValue('git.commitMessage.hatfield.model', requested)
    const { options } = await readAgentOptions(sender, 'commit-message', 'hatfield', model)
    return { ok: true, options }
  } catch (error) {
    return { ok: false, error: message(error) }
  }
}

export function registerCommitMessageIpc(): void {
  settingsStore.onChange(({ values }) => {
    for (const { provider, controller } of probes.values())
      if (!agentEnabled(values, provider)) controller.abort()
  })
  handleTrusted(COMMIT_MESSAGE_CHANNELS.generate, (event, request) =>
    answered(generate(event.sender, request))
  )
  handleTrusted(COMMIT_MESSAGE_CHANNELS.cancel, (event) => {
    running.get(event.sender.id)?.abort()
  })
  handleTrusted(COMMIT_MESSAGE_CHANNELS.hatfieldOptions, (event, model) =>
    hatfieldOptions(event.sender, model)
  )
}

/**
 * Stops every generation and options read, refuses those that arrive later, and resolves once their
 * agents have exited.
 */
export async function endCommitMessageAgents(): Promise<void> {
  quitting = true
  for (const controller of running.values()) controller.abort()
  for (const { controller } of probes.values()) controller.abort()
  await Promise.allSettled(answering)
  await agentsStopped()
}
