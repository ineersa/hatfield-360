import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type BriefItem,
  type BriefPreviewResult,
  type BriefRequest,
  type BriefResult,
  GITHUB_BRIEF_CHANNELS
} from '../../shared/github-brief-api'
import type { ItemFilter } from '../../shared/github-attention'
import { isPlainObject } from '../../shared/plain-object'
import { type BriefAgentSelection, briefAgentOf, sameBriefAgent } from '../../shared/github-brief'
import { CHAT_PROVIDERS, type ChatProvider, type Settings } from '../../shared/settings-api'
import type { AgentProfile } from '../../shared/agent-api'
import { agentsStopped } from '../chat/acp-agent-process'
import {
  type ChatAgentCommand,
  claudeAgentCommand,
  hatfieldAgentCommand
} from '../chat/chat-agent-launch'
import { runOneTurn, TurnRefused } from '../chat/one-turn-agent'
import {
  BriefAgentRevision,
  briefAgentRefusal,
  briefPoints,
  briefPrompt,
  briefSnapshot,
  GITHUB_AUTH_ENV
} from '../github/attention-brief'
import { readAttention } from '../github/attention-store'
import { settingsStore } from '../settings/settings-store'
import { handleTrusted } from './trusted-ipc'

/** What a window was shown and may send once: the snapshot, and what it was taken from. */
type Preview = {
  id: string
  request: BriefRequest
  items: BriefItem[]
  agent: BriefAgentSelection
  /** `agentRevision` when the preview began: the agent the user confirmed. */
  revision: number
}

/**
 * Changes of the selected chat agent: a preview or brief begun before one never reaches an agent,
 * even when the setting is changed back.
 */
const agentRevision = new BriefAgentRevision()
/** Why a brief was stopped when the agent changed under it. */
const AGENT_CHANGED = new Error('The chat agent changed.')
const SETTINGS_CHANGED =
  'The chat agent in Settings changed while the brief was being prepared, so nothing is shown or sent. Brief me again.'

/** Each window's last preview, by its webContents id. */
const previews = new Map<number, Preview>()
/** Each window's latest preview request: an earlier one still under way is never kept. */
const requested = new Map<number, object>()
/**
 * Each window's running brief, by its webContents id: only that window may stop it (`stop`); a
 * change of the selected agent stops it while it is still being set up (`setup`).
 */
const running = new Map<number, { stop: AbortController; setup: AbortController }>()
/** Windows whose previews and brief are dropped once they are destroyed. */
const watched = new Set<number>()
/** Briefs not yet answered: quitting waits for their agents. */
const answering = new Set<Promise<unknown>>()
let quitting = false

const LIMIT = 300
/** A window's basis names at most a brief's items and its accounts: far below this. */
const BASIS_LIMIT = 65_536

const isFilter = (value: unknown): value is ItemFilter =>
  value === 'all' || value === 'pull-requests' || value === 'issues'

function checkedRequest(request: unknown): BriefRequest {
  const invalid = new Error('Invalid brief request.')
  if (!isPlainObject(request) || !isPlainObject(request['scope'])) throw invalid
  const { query, filter, basis } = request
  const { kind, repository } = request['scope']
  if (typeof query !== 'string' || query.length > LIMIT) throw invalid
  if (!isFilter(filter)) throw invalid
  if (typeof basis !== 'string' || basis.length > BASIS_LIMIT) throw invalid
  if (kind === 'all' || kind === 'workspace') return { scope: { kind }, filter, query, basis }
  if (kind === 'repository' && typeof repository === 'string' && repository.length <= LIMIT)
    return { scope: { kind, repository }, filter, query, basis }
  throw invalid
}

/** The agent selected in Settings now, or why a brief can't run on it; nothing is started. */
async function briefAgent(): Promise<BriefAgentSelection | { refused: string }> {
  const { values } = await settingsStore.view()
  // The first read is where changes start to count; a later one only ever repeats a change seen.
  settingsChanged(values)
  const selection = briefAgentOf(values)
  // Only the selected agent's profile is asked for: the other's state is no matter.
  const usable =
    !selection.enabled ||
    (await settingsStore.agentProfile(selection.provider).then(
      () => true,
      () => false
    ))
  const refused = briefAgentRefusal(selection, usable)
  return refused === null ? selection : { refused }
}

/** Settings changed: a change of the selected agent voids every preview and stops every brief not yet sent. */
function settingsChanged(values: Settings): void {
  if (!agentRevision.saw(values)) return
  previews.clear()
  for (const { setup } of running.values()) setup.abort(AGENT_CHANGED)
}

/** The snapshot of the request's visible Needs you items, from the queue of the accounts gh confirms now. */
async function snapshot(
  request: BriefRequest
): Promise<ReturnType<typeof briefSnapshot> | { status: 'unavailable'; message: string }> {
  const view = await readAttention()
  if (view.status !== 'ready')
    return { status: 'unavailable', message: 'gh isn’t signed in, so there is nothing to brief.' }
  return briefSnapshot(view.sources, view.workspaceRepositories, request, Date.now())
}

/** Forgets the window's preview and stops its brief once it is gone. */
function watch(sender: Electron.WebContents): void {
  if (watched.has(sender.id)) return
  const { id } = sender
  watched.add(id)
  sender.once('destroyed', () => {
    watched.delete(id)
    forget(id)
  })
}

/** Drops the window's preview and any still being prepared, and stops its brief. */
function forget(id: number): void {
  requested.delete(id)
  previews.delete(id)
  running.get(id)?.stop.abort()
}

async function preview(sender: Electron.WebContents, raw: unknown): Promise<BriefPreviewResult> {
  const request = checkedRequest(raw)
  // A new preview replaces the last one, and stops a brief still running for this window.
  const mine = {}
  forget(sender.id)
  requested.set(sender.id, mine)
  watch(sender)
  const revision = agentRevision.value
  // An agent the brief can't run on is refused before GitHub is read.
  const agent = await briefAgent()
  if (agentRevision.value !== revision) return { status: 'unavailable', message: SETTINGS_CHANGED }
  if ('refused' in agent) return { status: 'unavailable', message: agent.refused }
  const taken = await snapshot(request)
  if (taken.status !== 'ready') return taken
  if (quitting || sender.isDestroyed() || requested.get(sender.id) !== mine)
    return { status: 'unavailable', message: 'A newer brief replaced this one.' }
  // The agent changed while GitHub was read: it isn't the one the preview would name.
  if (agentRevision.value !== revision) return { status: 'unavailable', message: SETTINGS_CHANGED }
  const id = randomUUID()
  previews.set(sender.id, { id, request, items: taken.items, agent, revision })
  return {
    status: 'ready',
    preview: {
      previewId: id,
      provider:
        CHAT_PROVIDERS.find(({ value }) => value === agent.provider)?.name ?? agent.provider,
      model: agent.model,
      effort: agent.effort,
      items: taken.items,
      omitted: taken.omitted,
      unconfirmed: taken.unconfirmed,
      readAt: taken.readAt,
      basis: taken.basis
    }
  }
}

/** Fixed words for an agent that failed: its own message could quote paths, settings or tokens. */
const AGENT_FAILED: Record<ChatProvider, string> = {
  claude:
    'Claude Code couldn’t write the brief. Check that it is installed and logged in (run claude in a terminal and use /login), and the Claude launch profile in Settings.',
  // An older Hatfield may exit on `--tools=none` before it can be asked about isolation.
  hatfield:
    'Hatfield couldn’t write the brief. Check that it is installed, recent enough to keep a brief isolated (update it if not) and able to reach its model, and the Hatfield launch profile in Settings.'
}

/**
 * The selected agent's command from its launch profile, executable and arguments as Settings have
 * them, without gh's credentials. Hatfield runs temporary and without tools.
 */
async function briefCommand(
  provider: ChatProvider,
  profile: AgentProfile,
  cwd: string
): Promise<ChatAgentCommand> {
  return provider === 'hatfield'
    ? hatfieldAgentCommand(
        profile,
        cwd,
        app.getVersion(),
        undefined,
        ['--tools=none'],
        GITHUB_AUTH_ENV
      )
    : claudeAgentCommand(profile, cwd, app.getVersion(), app.getPath('userData'), GITHUB_AUTH_ENV)
}

const STOPPED: Partial<Record<string, string>> = {
  refusal: 'The model declined to write the brief.',
  max_tokens: 'The brief was cut off before it was finished. Try again.',
  max_turn_requests: 'The agent stopped before it finished the brief. Try again.'
}

/**
 * Sends the preview to the selected chat agent from its launch profile in Settings, in an empty
 * folder of its own, with no tool and without gh's credentials; Hatfield only once it promises an
 * isolated session. The profile is read for the launch itself; `revision` proves it is the agent
 * the user confirmed.
 */
async function brief(
  sender: Electron.WebContents,
  shown: Preview,
  { stop, setup }: { stop: AbortSignal; setup: AbortSignal }
): Promise<BriefResult> {
  const { provider, model, effort } = shown.agent
  const cwd = await mkdtemp(join(tmpdir(), 'hatfield-360-brief-'))
  try {
    const profile = await settingsStore.agentProfile(provider).catch(() => null)
    if (stop.aborted) return { status: 'cancelled' }
    if (setup.aborted || agentRevision.value !== shown.revision) return { status: 'changed' }
    if (profile === null)
      return {
        status: 'failed',
        message: briefAgentRefusal(shown.agent, false) ?? AGENT_FAILED[provider]
      }
    if (!sameBriefAgent({ ...shown.agent, profile }, shown.agent)) return { status: 'changed' }
    const command = await briefCommand(provider, profile, cwd)
    if (setup.aborted || agentRevision.value !== shown.revision) return { status: 'changed' }
    const reply = await runOneTurn(
      { command, cwd },
      { purpose: 'attention-brief', provider, prompt: briefPrompt(shown.items), model, effort },
      stop,
      setup
    )
    if (stop.aborted || sender.isDestroyed()) return { status: 'cancelled' }
    if (setup.aborted && reply.stopReason === 'cancelled') return { status: 'changed' }
    if (reply.stopReason === 'cancelled') return { status: 'cancelled' }
    if (reply.stopReason !== 'end_turn')
      return {
        status: 'failed',
        message: STOPPED[reply.stopReason] ?? 'The agent stopped before it finished the brief.'
      }
    const points = briefPoints(reply.text, shown.items)
    return points === null
      ? {
          status: 'failed',
          message:
            'The agent’s answer wasn’t a brief citing the items it was given, so nothing is shown. Try again.'
        }
      : { status: 'done', points }
  } catch (error) {
    if (stop.aborted) return { status: 'cancelled' }
    if (setup.aborted) return { status: 'changed' }
    return {
      status: 'failed',
      message: error instanceof TurnRefused ? error.message : AGENT_FAILED[provider]
    }
  } finally {
    // The agent's folder goes once the agent has exited.
    void agentsStopped().then(() => rm(cwd, { recursive: true, force: true }))
  }
}

/**
 * Sends the window's preview, once: refused when it isn't the one shown last, or when the account,
 * the items or the selected chat agent have changed since, so nothing but what the user confirmed
 * is sent.
 */
async function run(sender: Electron.WebContents, previewId: unknown): Promise<BriefResult> {
  if (typeof previewId !== 'string') throw new Error('Invalid brief request.')
  const shown = previews.get(sender.id)
  previews.delete(sender.id)
  if (quitting || shown?.id !== previewId || shown.revision !== agentRevision.value)
    return { status: 'changed' }
  // Registered before anything is read, so a Stop or a change that comes meanwhile is not lost.
  const controllers = { stop: new AbortController(), setup: new AbortController() }
  running.get(sender.id)?.stop.abort()
  running.set(sender.id, controllers)
  try {
    const now = await snapshot(shown.request)
    if (controllers.stop.signal.aborted) return { status: 'cancelled' }
    if (
      controllers.setup.signal.aborted ||
      now.status !== 'ready' ||
      JSON.stringify(now.items) !== JSON.stringify(shown.items)
    )
      return { status: 'changed' }
    return await brief(sender, shown, {
      stop: controllers.stop.signal,
      setup: controllers.setup.signal
    })
  } finally {
    if (running.get(sender.id) === controllers) running.delete(sender.id)
  }
}

function answered<T>(answer: Promise<T>): Promise<T> {
  answering.add(answer)
  const drop = (): void => {
    answering.delete(answer)
  }
  answer.then(drop, drop)
  return answer
}

/** An unexpected failure is reported in fixed words: its own message could quote content. */
const fixed = <T>(answer: Promise<T>, message: string): Promise<T> =>
  answer.catch(() => {
    throw new Error(message)
  })

export function registerGitHubBriefIpc(): void {
  settingsStore.onChange(({ values }) => settingsChanged(values))
  handleTrusted(GITHUB_BRIEF_CHANNELS.preview, (event, request) =>
    fixed(preview(event.sender, request), 'The brief couldn’t be prepared.')
  )
  handleTrusted(GITHUB_BRIEF_CHANNELS.run, (event, previewId) =>
    fixed(answered(run(event.sender, previewId)), 'The brief couldn’t be written.')
  )
  handleTrusted(GITHUB_BRIEF_CHANNELS.cancel, (event) => forget(event.sender.id))
}

/** Stops every brief, refuses those that arrive later, and resolves once their agents have exited. */
export async function endAttentionBriefs(): Promise<void> {
  quitting = true
  previews.clear()
  requested.clear()
  for (const { stop } of running.values()) stop.abort()
  await Promise.allSettled(answering)
  await agentsStopped()
}
