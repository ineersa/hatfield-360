import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { QueueScope } from '../../shared/github-attention'
import { briefBasis, briefEntries } from '../../shared/github-brief'
import {
  type BriefItem,
  type BriefPreviewResult,
  type BriefResult,
  GITHUB_BRIEF_CHANNELS
} from '../../shared/github-brief-api'
import { isPlainObject } from '../../shared/plain-object'
import { CHAT_PROVIDERS, type ChatProvider } from '../../shared/settings-api'
import { agentsStopped } from '../chat/acp-agent-process'
import { claudeAgentCommand, hatfieldAgentCommand } from '../chat/chat-agent-launch'
import { runOneTurn, TurnRefused } from '../chat/one-turn-agent'
import { briefItems, briefPoints, briefPrompt, GITHUB_AUTH_ENV } from '../github/attention-brief'
import { readAttention } from '../github/attention-store'
import { settingsStore } from '../settings/settings-store'
import { handleTrusted } from './trusted-ipc'

type ChatChoice = { provider: ChatProvider; model: string; effort: string }

/** What a window was shown and may send once: the snapshot, and what it was taken from. */
type Preview = {
  id: string
  request: BriefRequestChecked
  items: BriefItem[]
  basis: string
  choice: ChatChoice
}

type BriefRequestChecked = { scope: QueueScope; query: string }

/** Each window's last preview, by its webContents id. */
const previews = new Map<number, Preview>()
/** Each window's latest preview request: an earlier one still under way is never kept. */
const requested = new Map<number, object>()
/** Each window's running brief, by its webContents id: only that window may stop it. */
const running = new Map<number, AbortController>()
/** Briefs not yet answered: quitting waits for their agents. */
const answering = new Set<Promise<unknown>>()
let quitting = false

const LIMIT = 300

function checkedRequest(request: unknown): BriefRequestChecked {
  const invalid = new Error('Invalid brief request.')
  if (!isPlainObject(request) || !isPlainObject(request['scope'])) throw invalid
  const { query } = request
  const { kind, repository } = request['scope']
  if (typeof query !== 'string' || query.length > LIMIT) throw invalid
  if (kind === 'all' || kind === 'workspace') return { scope: { kind }, query }
  if (kind === 'repository' && typeof repository === 'string' && repository.length <= LIMIT)
    return { scope: { kind, repository }, query }
  throw invalid
}

async function chatChoice(): Promise<ChatChoice> {
  const { values } = await settingsStore.view()
  const provider = values['chat.provider']
  return provider === 'hatfield'
    ? {
        provider,
        model: values['chat.hatfield.model'],
        effort: values['chat.hatfield.effort']
      }
    : { provider, model: values['chat.model'], effort: values['chat.effort'] }
}

/** The snapshot of the request's visible Needs you items, from the queue of the accounts gh confirms now. */
async function snapshot(
  request: BriefRequestChecked
): Promise<
  | { status: 'ready'; items: BriefItem[]; omitted: number; basis: string; readAt: string }
  | Exclude<BriefPreviewResult, { status: 'ready' }>
> {
  const view = await readAttention()
  if (view.status !== 'ready')
    return { status: 'unavailable', message: 'gh isn’t signed in, so there is nothing to brief.' }
  const { entries, omitted } = briefEntries(
    view.sources,
    request.scope,
    request.query,
    view.workspaceRepositories,
    Date.now()
  )
  if (entries.length === 0) return { status: 'empty' }
  const readTimes = view.sources.flatMap((source) =>
    source.syncedAt !== null && entries.some((entry) => entry.account === source.account)
      ? [source.syncedAt]
      : []
  )
  return {
    status: 'ready',
    items: briefItems(entries),
    omitted,
    basis: briefBasis(view.sources, entries),
    readAt: readTimes.toSorted()[0] ?? ''
  }
}

async function preview(sender: Electron.WebContents, raw: unknown): Promise<BriefPreviewResult> {
  const request = checkedRequest(raw)
  // A new preview replaces the last one, and stops a brief still running for this window.
  const mine = {}
  requested.set(sender.id, mine)
  previews.delete(sender.id)
  running.get(sender.id)?.abort()
  const [taken, choice] = await Promise.all([snapshot(request), chatChoice()])
  if (taken.status !== 'ready') return taken
  if (requested.get(sender.id) !== mine)
    return { status: 'unavailable', message: 'A newer brief replaced this one.' }
  const id = randomUUID()
  previews.set(sender.id, { id, request, items: taken.items, basis: taken.basis, choice })
  return {
    status: 'ready',
    preview: {
      previewId: id,
      provider: CHAT_PROVIDERS.find(({ value }) => value === choice.provider)?.name ?? '',
      model: choice.model,
      effort: choice.effort,
      items: taken.items,
      omitted: taken.omitted,
      readAt: taken.readAt,
      basis: taken.basis
    }
  }
}

const sameChoice = (a: ChatChoice, b: ChatChoice): boolean =>
  a.provider === b.provider && a.model === b.model && a.effort === b.effort

/** Fixed words for an agent that failed: its own message could quote paths, settings or tokens. */
const AGENT_FAILED: Record<ChatProvider, string> = {
  claude:
    'Claude Code couldn’t write the brief. Check that it is installed and logged in (run claude in a terminal and use /login), and the Claude launch profile in Settings.',
  hatfield:
    'Hatfield couldn’t write the brief. It needs Hatfield 0.2.1 or later, which can run without tools, and a working Hatfield launch profile in Settings.'
}

const STOPPED: Partial<Record<string, string>> = {
  refusal: 'The model declined to write the brief.',
  max_tokens: 'The brief was cut off before it was finished. Try again.',
  max_turn_requests: 'The agent stopped before it finished the brief. Try again.'
}

/** Sends the preview to the chat agent from Settings, in an empty folder of its own, with no tool. */
async function brief(
  sender: Electron.WebContents,
  shown: Preview,
  signal: AbortSignal
): Promise<BriefResult> {
  const { provider, model, effort } = shown.choice
  const cwd = await mkdtemp(join(tmpdir(), 'hatfield-360-brief-'))
  try {
    if (signal.aborted) return { status: 'cancelled' }
    const command =
      provider === 'hatfield'
        ? hatfieldAgentCommand(
            await settingsStore.agentProfile('hatfield'),
            cwd,
            app.getVersion(),
            undefined,
            ['--tools=none'],
            GITHUB_AUTH_ENV
          )
        : await claudeAgentCommand(
            await settingsStore.agentProfile('claude'),
            cwd,
            app.getVersion(),
            app.getPath('userData'),
            GITHUB_AUTH_ENV
          )
    const reply = await runOneTurn(
      { command, cwd },
      { purpose: 'attention-brief', provider, prompt: briefPrompt(shown.items), model, effort },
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
      message: error instanceof TurnRefused ? error.message : AGENT_FAILED[provider]
    }
  } finally {
    // The agent's folder goes once it has exited: Hatfield deletes its temporary session first.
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
  const closed = (): void => controller.abort()
  sender.once('destroyed', closed)
  try {
    const [now, choice] = await Promise.all([snapshot(shown.request), chatChoice()])
    if (controller.signal.aborted) return { status: 'cancelled' }
    if (
      now.status !== 'ready' ||
      now.basis !== shown.basis ||
      JSON.stringify(now.items) !== JSON.stringify(shown.items) ||
      !sameChoice(choice, shown.choice)
    )
      return { status: 'changed' }
    return await brief(sender, shown, controller.signal)
  } finally {
    sender.off('destroyed', closed)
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
  handleTrusted(GITHUB_BRIEF_CHANNELS.cancel, (event) => {
    requested.delete(event.sender.id)
    previews.delete(event.sender.id)
    running.get(event.sender.id)?.abort()
  })
}

/** Stops every brief, refuses those that arrive later, and resolves once their agents have exited. */
export async function endAttentionBriefs(): Promise<void> {
  quitting = true
  previews.clear()
  for (const controller of running.values()) controller.abort()
  await Promise.allSettled(answering)
  await agentsStopped()
}
