import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { mainErrorMessage } from '@/lib/main-error-message'
import { useSettingsStore } from '@/state/settings-store'
import type { AgentProfile } from '../../../../shared/agent-api'
import type { AgentChoicesOutcome } from '../../../../shared/chat-agent-api'
import { sameProfile } from '../../../../shared/github-brief'
import {
  agentEnabled,
  CHAT_CHOICES,
  CHAT_PROVIDERS,
  type ChatProvider,
  HIDDEN_CHOICE
} from '../../../../shared/settings-api'
import { HATFIELD_DEFAULT, SettingPicker } from './SettingPicker'

/** What one read of the agent's choices was for; a new object is a new read. */
type ChoicesRequest = { profile: AgentProfile; model: string | null; attempt: number }

const HIDDEN = { value: HIDDEN_CHOICE, name: 'Hidden' }

/** The agent's launch profile as main has it: the same object until what it holds changes. */
function useSavedProfile(provider: ChatProvider): AgentProfile {
  const last = useRef<AgentProfile | null>(null)
  return useSettingsStore((state) => {
    const profile = state.saved[`agents.${provider}`]
    if (last.current === null || !sameProfile(last.current, profile)) last.current = profile
    return last.current
  })
}

/** Whether the element is on screen, so a section hidden or scrolled away starts no agent. */
function useOnScreen(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const element = useRef<HTMLDivElement>(null)
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    if (!element.current) return undefined
    const observer = new IntersectionObserver((entries) =>
      setOnScreen(entries.at(-1)?.isIntersecting === true)
    )
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [])
  return [element, onScreen]
}

function ProviderChoices({
  provider,
  enabled,
  ready
}: {
  provider: ChatProvider
  /** Turned on here, though main may not have saved that yet. */
  enabled: boolean
  /** Main has this agent selected and turned on: otherwise nothing is read. */
  ready: boolean
}): React.JSX.Element {
  const keys = CHAT_CHOICES[provider]
  const name = CHAT_PROVIDERS.find(({ value }) => value === provider)?.name ?? provider
  const model = useSettingsStore((state) => state.values[keys.model])
  const effort = useSettingsStore((state) => state.values[keys.effort])
  const savedModel = useSettingsStore((state) => state.saved[keys.model])
  const profile = useSavedProfile(provider)
  const [element, onScreen] = useOnScreen()
  const [attempt, setAttempt] = useState(0)
  const modelHidden = model === HIDDEN_CHOICE
  const effortHidden = effort === HIDDEN_CHOICE
  const request = useMemo<ChoicesRequest>(
    () => ({ profile, model: savedModel === HIDDEN_CHOICE ? null : savedModel, attempt }),
    [profile, savedModel, attempt]
  )
  // The last request made on screen: going off screen neither drops its read nor starts another.
  const [asked, setAsked] = useState<ChoicesRequest | null>(null)
  if (ready && onScreen && asked !== request) setAsked(request)
  const [read, setRead] = useState<{
    request: ChoicesRequest
    outcome: AgentChoicesOutcome
  } | null>(null)
  // Turned off, what was read goes: on again, the agent is asked anew.
  if (!ready && asked !== null) setAsked(null)
  if (!ready && read !== null) setRead(null)
  useEffect(() => {
    if (asked === null) return undefined
    let current = true
    void window.desktop
      .chatAgentChoices(provider, asked.model)
      .catch((error: unknown): AgentChoicesOutcome => ({
        ok: false,
        error: mainErrorMessage(error),
        models: []
      }))
      .then((outcome) => {
        if (current) setRead({ request: asked, outcome })
      })
    return () => {
      current = false
    }
  }, [provider, asked])

  // Another profile may offer other models, so its predecessor's list goes at once.
  const outcome = read?.request.profile === profile ? read.outcome : null
  // While another model's options are read the models stay listed; the efforts aren't its own.
  const reading = read?.request !== request || model !== savedModel
  const choices = outcome?.ok === true ? outcome : null
  const modelGone = !reading && !modelHidden && choices?.modelOffered === false
  const efforts = reading ? [] : (choices?.efforts ?? [])
  const effortGone =
    !reading &&
    choices?.modelOffered === true &&
    effort !== '' &&
    !effortHidden &&
    !efforts.some((choice) => choice.value === effort)
  // Claude Code is asked as Brief me runs it, without the user's own settings, which a chat loads.
  const chatsWithout =
    provider === 'claude'
      ? 'New chats use it if your own Claude Code settings offer it, else the default.'
      : 'New chats use the default.'
  const ownDefault = provider === 'hatfield' ? [HATFIELD_DEFAULT] : []
  const modelLoading = enabled && reading && outcome === null
  const effortLoading = enabled && reading
  return (
    <div ref={element} className="flex flex-col gap-2 pt-3">
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <SettingPicker
          settingKey={keys.model}
          label="Model"
          loading={modelLoading}
          triggerClassName="w-56 max-w-full justify-between"
          choices={[...ownDefault, ...(outcome?.models ?? []), ...(modelHidden ? [HIDDEN] : [])]}
        />
        <SettingPicker
          settingKey={keys.effort}
          label="Reasoning effort"
          loading={effortLoading}
          triggerClassName="w-40 max-w-full justify-between"
          choices={[...ownDefault, ...efforts, ...(effortHidden ? [HIDDEN] : [])]}
        />
      </div>
      {enabled && reading && <p className="type-hint">Reading {name}&apos;s models…</p>}
      {(modelHidden || effortHidden) && (
        <p className="type-hint">
          The saved{' '}
          {[modelHidden && 'model', effortHidden && 'reasoning effort']
            .filter(Boolean)
            .join(' and ')}{' '}
          {modelHidden && effortHidden
            ? 'look like credentials, so they aren’t'
            : 'looks like a credential, so it isn’t'}{' '}
          shown. Choose another or reset it.
        </p>
      )}
      {modelGone && (
        <p className="type-hint">
          {name} doesn&apos;t offer the model “{model}”, so Brief me won&apos;t run until you choose
          another model. {chatsWithout}
        </p>
      )}
      {effortGone && (
        <p className="type-hint">
          This model doesn&apos;t offer the reasoning effort “{effort}”, so Brief me won&apos;t run
          until you choose another {efforts.length + ownDefault.length > 0 ? 'effort' : 'model'}.{' '}
          {chatsWithout}
        </p>
      )}
      {outcome?.ok === false && (
        <div className="flex flex-wrap items-center gap-2">
          {!reading && (
            <p role="alert" className="type-hint text-error">
              {outcome.error}
            </p>
          )}
          <Button size="xs" variant="outline" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </Button>
        </div>
      )}
    </div>
  )
}

/** The selected chat agent's model and effort, which new chats and GitHub's Brief me start from. */
export function ChatAgentChoices(): React.JSX.Element {
  const provider = useSettingsStore((state) => state.values['chat.provider'])
  const ready = useSettingsStore(
    ({ loaded, saved }) =>
      loaded && saved['chat.provider'] === provider && agentEnabled(saved, provider)
  )
  const enabled = useSettingsStore(({ values }) => agentEnabled(values, provider))
  return <ProviderChoices key={provider} provider={provider} enabled={enabled} ready={ready} />
}
