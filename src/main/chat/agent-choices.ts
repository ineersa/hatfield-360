import type { AgentProfile } from '../../shared/agent-api'
import type {
  AgentChoice,
  AgentChoicesOutcome,
  ChatConfigOption
} from '../../shared/chat-agent-api'
import { credentialFree } from '../../shared/credential-text'
import { CHAT_CHOICES, CHAT_PROVIDERS, type ChatProvider } from '../../shared/settings-api'
import { overridesConversation } from '../agent-mail/worker-launch-args'
import { plainText } from '../github/attention-brief'
import { settingAccepts } from '../settings/settings-document'
import type { AgentOptionsRead } from './one-turn-agent'

/** More choices than any agent lists; the rest are left out. */
const CHOICE_LIMIT = 500
const NAME_LIMIT = 120

const providerName = (provider: ChatProvider): string =>
  CHAT_PROVIDERS.find(({ value }) => value === provider)?.name ?? provider

/**
 * Why the agent isn't started to list its choices, or null when it is. Claude Code's arguments could
 * give it folders, tools or servers, so as for Brief me it is started only without any. Hatfield's
 * may be what runs it (`php hatfield.phar`), so only those choosing a prompt, conversation or folder
 * keep it from being started.
 */
export function choicesRefusal(provider: ChatProvider, profile: AgentProfile): string | null {
  if (provider === 'hatfield')
    return overridesConversation(provider, profile)
      ? "Hatfield's models aren't listed for a launch profile whose arguments choose a prompt, conversation or folder, so nothing was started. Remove those arguments from the profile to choose here."
      : null
  return profile.args.length > 0
    ? "Claude Code's models are listed only for a launch profile without arguments, which Brief me needs too: arguments could give it folders, tools or servers. A chat still runs with them, and the model and effort chosen there are saved here."
    : null
}

/** A model Settings may ask the agent about: one they could save, and not shaped like a credential. */
export const askableModel = (provider: ChatProvider, model: unknown): model is string =>
  typeof model === 'string' &&
  settingAccepts(CHAT_CHOICES[provider].model, model) &&
  credentialFree(model)

/**
 * The option's choices that Settings could save, by id and name only. An id that is empty, can't be
 * saved or is shaped like a credential is left out, never rewritten; a name unfit to show gives way
 * to the id.
 */
function choicesOf(
  option: ChatConfigOption | undefined,
  key: (typeof CHAT_CHOICES)[ChatProvider]['model' | 'effort']
): AgentChoice[] {
  const choices = new Map<string, AgentChoice>()
  for (const { value, name } of option?.options ?? []) {
    if (choices.size === CHOICE_LIMIT) break
    if (value === '' || choices.has(value)) continue
    if (!settingAccepts(key, value) || !credentialFree(value)) continue
    const shown = name !== '' && plainText(name, NAME_LIMIT) === name ? name : value
    choices.set(value, { value, name: shown })
  }
  return [...choices.values()]
}

/**
 * What Settings show of a session asked to run on `model` (empty for the agent's default, null for
 * none). When the agent offered `model` but doesn't run on it, the efforts would be another model's:
 * none are given, only the models, to choose another. A model it never offered is only said not to be.
 */
export function agentChoices(
  provider: ChatProvider,
  read: AgentOptionsRead,
  model: string | null
): AgentChoicesOutcome {
  const keys = CHAT_CHOICES[provider]
  const name = providerName(provider)
  const models = choicesOf(read.models, keys.model)
  if (models.length === 0)
    return { ok: false, error: `${name} listed no models that Settings can use.`, models }
  const modelOffered = model === '' || read.models?.options.some(({ value }) => value === model)
  const current = read.options.find(({ id }) => id === 'model')?.currentValue
  if (model !== '' && modelOffered && current !== model)
    return {
      ok: false,
      error: `${name} didn't switch to the chosen model, so its reasoning efforts can't be listed. Choose another model or try again.`,
      models
    }
  const effort = read.options.find(({ id }) => id === 'effort')
  return {
    ok: true,
    modelOffered: modelOffered === true,
    models,
    efforts: modelOffered ? choicesOf(effort, keys.effort) : []
  }
}
