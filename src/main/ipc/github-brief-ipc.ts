import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { briefBasis, briefEntries } from '../../shared/github-brief'
import {
  type BriefItem,
  type BriefPreviewResult,
  type BriefRequest,
  type BriefResult,
  GITHUB_BRIEF_CHANNELS
} from '../../shared/github-brief-api'
import type { ItemFilter } from '../../shared/github-attention'
import { isPlainObject } from '../../shared/plain-object'
import type { AgentProfile } from '../../shared/agent-api'
import { agentsStopped } from '../chat/acp-agent-process'
import { claudeAgentCommand } from '../chat/chat-agent-launch'
import { runOneTurn, TurnRefused } from '../chat/one-turn-agent'
import {
  briefAgentRefusal,
  briefItems,
  briefPoints,
  briefPrompt,
  GITHUB_AUTH_ENV
} from '../github/attention-brief'
import { readAttention } from '../github/attention-store'
import { settingsStore } from '../settings/settings-store'
import { handleTrusted } from './trusted-ipc'

/** The chat agent a brief runs on: Claude Code from its launch profile, on the chat's model and effort. */
type BriefAgent = {
  profile: AgentProfile
  model: string
  effort: string
  /** All of it, to tell whether it changed: the user confirmed sending to this agent. */
  bound: string
}

/** What a window was shown and may send once: the snapshot, and what it was taken from. */
type Preview = {
  id: string
  request: BriefRequest
  items: BriefItem[]
  basis: string
  agent: BriefAgent
}

/** Each window's last preview, by its webContents id. */
const previews = new Map<number, Preview>()
/** Each window's latest preview request: an earlier one still under way is never kept. */
const requested = new Map<number, object>()
/** Each window's running brief, by its webContents id: only that window may stop it. */
const running = new Map<number, AbortController>()
/** Windows whose previews and brief are dropped once they are destroyed. */
const watched = new Set<number>()
/** Briefs not yet answered: quitting waits for their agents. */
const answering = new Set<Promise<unknown>>()
let quitting = false

const LIMIT = 300

const isFilter = (value: unknown): value is ItemFilter =>
  value === 'all' || value === 'pull-requests' || value === 'issues'

function checkedRequest(request: unknown): BriefRequest {
  const invalid = new Error('Invalid brief request.')
  if (!isPlainObject(request) || !isPlainObject(request['scope'])) throw invalid
  const { query, filter } = request
  const { kind, repository } = request['scope']
  if (typeof query !== 'string' || query.length > LIMIT) throw invalid
  if (!isFilter(filter)) throw invalid
  if (kind === 'all' || kind === 'workspace') return { scope: { kind }, filter, query }
  if (kind === 'repository' && typeof repository === 'string' && repository.length <= LIMIT)
    return { scope: { kind, repository }, filter, query }
  throw invalid
}

/** The agent from Settings now, or why a brief can't run on it; nothing is started. */
async function briefAgent(): Promise<BriefAgent | { refused: string }> {
  const { values } = await settingsStore.view()
  let profile: AgentProfile
  try {
    profile = await settingsStore.agentProfile('claude')
  } catch {
    return {
      refused:
        'The Claude launch profile in settings.json can’t be used, so nothing was sent. Fix it in Settings.'
    }
  }
  const refused = briefAgentRefusal(values['chat.provider'], profile)
  if (refused !== null) return { refused }
  const model = values['chat.model']
  const effort = values['chat.effort']
  return { profile, model, effort, bound: JSON.stringify([profile, model, effort]) }
}

/** The snapshot of the request's visible Needs you items, from the queue of the accounts gh confirms now. */
async function snapshot(request: BriefRequest): Promise<
  | {
      status: 'ready'
      items: BriefItem[]
      omitted: number
      unconfirmed: number
      basis: string
      readAt: string
    }
  | Exclude<BriefPreviewResult, { status: 'ready' }>
> {
  const view = await readAttention()
  if (view.status !== 'ready')
    return { status: 'unavailable', message: 'gh isn’t signed in, so there is nothing to brief.' }
  const { entries, omitted, unconfirmed } = briefEntries(
    view.sources,
    request,
    view.workspaceRepositories,
    Date.now()
  )
  if (entries.length === 0) return { status: 'empty' }
  // When each briefed item was read: pull requests and issues are read apart.
  const readTimes = entries.flatMap(({ account, item }) => {
    const source = view.sources.find((each) => each.account === account)
    const readAt = item.kind === 'issue' ? source?.incoming.syncedAt : source?.syncedAt
    return typeof readAt === 'string' ? [readAt] : []
  })
  return {
    status: 'ready',
    items: briefItems(entries),
    omitted,
    unconfirmed,
    basis: briefBasis(view.sources, entries),
    readAt: readTimes.toSorted()[0] ?? ''
  }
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
  running.get(id)?.abort()
}

async function preview(sender: Electron.WebContents, raw: unknown): Promise<BriefPreviewResult> {
  const request = checkedRequest(raw)
  // A new preview replaces the last one, and stops a brief still running for this window.
  const mine = {}
  forget(sender.id)
  requested.set(sender.id, mine)
  watch(sender)
  // An agent the brief can't run on is refused before GitHub is read.
  const agent = await briefAgent()
  if ('refused' in agent) return { status: 'unavailable', message: agent.refused }
  const taken = await snapshot(request)
  if (taken.status !== 'ready') return taken
  if (quitting || sender.isDestroyed() || requested.get(sender.id) !== mine)
    return { status: 'unavailable', message: 'A newer brief replaced this one.' }
  const id = randomUUID()
  previews.set(sender.id, { id, request, items: taken.items, basis: taken.basis, agent })
  return {
    status: 'ready',
    preview: {
      previewId: id,
      provider: 'Claude Code',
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
const AGENT_FAILED =
  'Claude Code couldn’t write the brief. Check that it is installed and logged in (run claude in a terminal and use /login), and the Claude launch profile in Settings.'

const STOPPED: Partial<Record<string, string>> = {
  refusal: 'The model declined to write the brief.',
  max_tokens: 'The brief was cut off before it was finished. Try again.',
  max_turn_requests: 'The agent stopped before it finished the brief. Try again.'
}

/**
 * Sends the preview to Claude Code from the profile the user confirmed, in an empty folder of its
 * own, with no tool and without gh's credentials.
 */
async function brief(
  sender: Electron.WebContents,
  shown: Preview,
  signal: AbortSignal
): Promise<BriefResult> {
  const { profile, model, effort } = shown.agent
  const cwd = await mkdtemp(join(tmpdir(), 'hatfield-360-brief-'))
  try {
    if (signal.aborted) return { status: 'cancelled' }
    const command = await claudeAgentCommand(
      profile,
      cwd,
      app.getVersion(),
      app.getPath('userData'),
      GITHUB_AUTH_ENV
    )
    const reply = await runOneTurn(
      { command, cwd },
      { purpose: 'attention-brief', prompt: briefPrompt(shown.items), model, effort },
      signal
    )
    if (reply.stopReason === 'cancelled' || signal.aborted || sender.isDestroyed())
      return { status: 'cancelled' }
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
    if (signal.aborted) return { status: 'cancelled' }
    return {
      status: 'failed',
      message: error instanceof TurnRefused ? error.message : AGENT_FAILED
    }
  } finally {
    // The agent's folder goes once the agent has exited.
    void agentsStopped().then(() => rm(cwd, { recursive: true, force: true }))
  }
}

/**
 * Sends the window's preview, once: refused when it isn't the one shown last, or when the account,
 * the items or the chat agent have changed since, so nothing but what the user confirmed is sent.
 */
async function run(sender: Electron.WebContents, previewId: unknown): Promise<BriefResult> {
  if (typeof previewId !== 'string') throw new Error('Invalid brief request.')
  const shown = previews.get(sender.id)
  previews.delete(sender.id)
  if (quitting || shown?.id !== previewId) return { status: 'changed' }
  // Registered before anything is read, so a Stop that comes meanwhile is not lost.
  const controller = new AbortController()
  running.get(sender.id)?.abort()
  running.set(sender.id, controller)
  try {
    const [now, agent] = await Promise.all([snapshot(shown.request), briefAgent()])
    if (controller.signal.aborted) return { status: 'cancelled' }
    if (
      now.status !== 'ready' ||
      now.basis !== shown.basis ||
      JSON.stringify(now.items) !== JSON.stringify(shown.items) ||
      'refused' in agent ||
      agent.bound !== shown.agent.bound
    )
      return { status: 'changed' }
    return await brief(sender, shown, controller.signal)
  } finally {
    if (running.get(sender.id) === controller) running.delete(sender.id)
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
  for (const controller of running.values()) controller.abort()
  await Promise.allSettled(answering)
  await agentsStopped()
}
