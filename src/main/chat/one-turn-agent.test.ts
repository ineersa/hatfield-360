import type {
  InitializeResponse,
  SessionSystemPromptCapabilities
} from '@agentclientprotocol/sdk/unstable'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  COMMIT_MESSAGE_INSTRUCTIONS,
  COMMIT_MESSAGE_PATH,
  makeCommitMessageRepo
} from '../../../tests/fixtures/acp/commit-message-repo.mjs'
import { parseCassette, serializeCassette } from '../../../tests/fixtures/acp/cassette.mjs'
import {
  commitMessageContext,
  commitMessagePrompt,
  contextDiffs
} from '../git/commit-message-context'
import { isPlainObject } from '../../shared/plain-object'
import { ATTENTION_BRIEF_SYSTEM_PROMPT } from '../github/attention-brief'
import type { ChatAgentCommand } from './chat-agent-launch'
import { agentsStopped } from './acp-agent-process'
import { newSessionRequest } from './chat-session-options'
import type { ChatConfigId } from '../../shared/chat-agent-api'
import {
  agentConfigOptions,
  hatfieldIsolated,
  oneTurnSessionRequest,
  requireBriefSetting,
  runOneTurn,
  SetupStopped,
  TurnRefused
} from './one-turn-agent'

const fixtures = resolve(import.meta.dirname, '../../../tests/fixtures/acp')
/** The model the Hatfield commit-message cassettes were recorded on: it offers only three efforts. */
const MODEL = 'zai/glm-5.3-flash'

let work: string
let cwd: string

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'one-turn-agent-'))
  cwd = join(work, 'repo')
  await cp(join(fixtures, 'repo'), cwd, { recursive: true })
})
afterEach(() => rm(work, { recursive: true, force: true }))

/** Hatfield's recording, replayed: the replayer stops on any message the recording didn't get. */
const replayed = (cassette: string): ChatAgentCommand => ({
  file: process.execPath,
  args: [join(fixtures, 'acp-replayer.mjs')],
  env: {
    PATH: process.env['PATH'] ?? '',
    HATFIELD_CHAT_CASSETTE: cassette.startsWith('/')
      ? cassette
      : join(fixtures, 'hatfield', `${cassette}.jsonl`)
  }
})

it("reads Hatfield's models and the efforts of the chosen model, which differ from its default's", async () => {
  const { options } = await agentConfigOptions(
    { command: replayed('commit-message-options'), cwd },
    'hatfield',
    MODEL,
    new AbortController().signal
  )
  expect(options.map((option) => option.id)).toEqual(['model', 'effort'])
  const [models, efforts] = options
  expect(models?.currentValue).toBe(MODEL)
  expect(models?.options.map((choice) => choice.value)).toContain('openai-codex/gpt-6-astra')
  expect(efforts?.options.map((choice) => choice.value)).toEqual(['low', 'high', 'max'])
})

it('has Hatfield write a commit message from the diffs in its prompt, on the model and effort chosen', async () => {
  makeCommitMessageRepo(cwd)
  const context = await commitMessageContext(cwd, { paths: [COMMIT_MESSAGE_PATH], amend: false })
  const reply = await runOneTurn(
    { command: replayed('commit-message'), cwd },
    {
      purpose: 'commit-message',
      provider: 'hatfield',
      prompt: `${commitMessagePrompt(context, COMMIT_MESSAGE_INSTRUCTIONS)}\n\n${await contextDiffs(cwd, context, new AbortController().signal)}`,
      model: MODEL,
      effort: 'low',
      diff: () => Promise.reject(new Error('Hatfield is offered no file_diff tool'))
    },
    new AbortController().signal
  )
  expect(reply).toEqual({
    stopReason: 'end_turn',
    text: 'greeting: Change greeting message to "Welcome back"'
  })
})

it('refuses a Hatfield too old to take the system prompt', async () => {
  await expect(
    runOneTurn(
      { command: replayed('old'), cwd },
      {
        purpose: 'commit-message',
        provider: 'hatfield',
        prompt: 'unused',
        model: '',
        effort: '',
        diff: () => Promise.reject(new Error('unused'))
      },
      new AbortController().signal
    )
  ).rejects.toThrow('Update Hatfield to v0.1.12 or later.')
})

type CassetteEntry = ReturnType<typeof parseCassette>['entries'][number]

/** The recorded message with `params` (a request's) or `result` (an answer's) changed. */
function changed(
  entry: CassetteEntry,
  key: 'params' | 'result',
  change: (recorded: unknown) => unknown
): CassetteEntry {
  const { message } = entry
  if (!isPlainObject(message)) throw new Error('A recorded message is a JSON object.')
  return { ...entry, message: { ...message, [key]: change(message[key]) } }
}

/**
 * Claude Code's commit-message recording as an Attention brief's turn, cut after entry `last`: its
 * session asked for as a brief's and its prompt the brief's, without the app's file_diff server.
 */
async function briefCassette(
  last: number,
  change: (entry: CassetteEntry, index: number) => CassetteEntry = (entry) => entry
): Promise<string> {
  const recorded = parseCassette(await readFile(join(fixtures, 'commit-message.jsonl'), 'utf8'))
  // The file_diff server's messages (3-6, 9-10) are not part of a brief.
  const kept = [0, 1, 2, 7, 8, 11, 12, 13, 14, 15, 16].filter((index) => index <= last)
  const entries = kept.flatMap((index) => {
    const entry = recorded.entries[index]
    if (entry === undefined) return []
    if (index === 2)
      return [
        changed(entry, 'params', () =>
          newSessionRequest({
            cwd: '<cwd>',
            additionalDirectories: [],
            instructions: '',
            mcpServers: [],
            purpose: 'attention-brief'
          })
        )
      ]
    if (index === 14)
      return [
        changed(entry, 'params', () => ({
          sessionId: '<id:4>',
          prompt: [{ type: 'text', text: BRIEF_PROMPT }]
        }))
      ]
    return [change(entry, index)]
  })
  const file = join(work, 'brief.jsonl')
  await writeFile(file, serializeCassette(recorded.header, entries))
  return file
}

const BRIEF_PROMPT = 'Write the brief.'

/** A brief's turn on the model and effort the recording set. */
const briefTurn = (cassette: string): Promise<unknown> =>
  runOneTurn(
    { command: replayed(cassette), cwd },
    {
      purpose: 'attention-brief',
      provider: 'claude',
      prompt: BRIEF_PROMPT,
      model: 'haiku',
      effort: 'low'
    },
    new AbortController().signal
  )

it('refuses a brief, before its prompt, when the chosen model offers no effort to set', async () => {
  // Claude Code's answer to the model switch, without the effort option a model may lack.
  const cassette = await briefCassette(12, (entry, index) =>
    index === 11
      ? changed(entry, 'result', (result) =>
          isPlainObject(result) && Array.isArray(result['configOptions'])
            ? {
                ...result,
                configOptions: result['configOptions'].filter(
                  (option: unknown) => !isPlainObject(option) || option['id'] !== 'effort'
                )
              }
            : result
        )
      : entry
  )
  await expect(briefTurn(cassette)).rejects.toThrow(
    'Claude Code can’t run on the chat effort chosen in Settings, so nothing was sent.'
  )
})

it('stops a brief whose agent calls a tool, and drops its answer', async () => {
  // The recorded turn calls file_diff right after its prompt; the recording ends there.
  await expect(briefTurn(await briefCassette(16))).rejects.toThrow(
    'The agent tried to use a tool, so the turn was stopped and its answer dropped.'
  )
})

it('refuses a brief on the recorded Hatfield, which promises no isolation, before any session', async () => {
  // The genuine recording, unchanged: it answers initialize, and has no answer to a brief's session.
  await expect(
    runOneTurn(
      { command: replayed('commit-message'), cwd },
      {
        purpose: 'attention-brief',
        provider: 'hatfield',
        prompt: BRIEF_PROMPT,
        model: MODEL,
        effort: 'low'
      },
      new AbortController().signal
    )
  ).rejects.toThrow(
    /^This Hatfield can’t promise a brief session without its own instructions, tools or history/
  )
})

/** The session a brief on `provider` asks for. */
const briefSession = (provider: 'claude' | 'hatfield') =>
  oneTurnSessionRequest(
    { purpose: 'attention-brief', provider, prompt: BRIEF_PROMPT, model: '', effort: '' },
    '/brief',
    []
  )

it('asks Hatfield for a brief session with only the brief’s instructions, in override mode, and keeps its other turns appending', () => {
  expect(briefSession('hatfield')).toEqual({
    cwd: '/brief',
    mcpServers: [],
    systemPrompt: {
      mode: 'override',
      content: [{ type: 'text', text: ATTENTION_BRIEF_SYSTEM_PROMPT }]
    }
  })
  // Claude Code's brief: its own system prompt in place of Claude Code's, no setting sources.
  expect(briefSession('claude')).toMatchObject({
    cwd: '/brief',
    mcpServers: [],
    _meta: {
      systemPrompt: ATTENTION_BRIEF_SYSTEM_PROMPT,
      claudeCode: { options: { tools: [], strictMcpConfig: true, settingSources: [] } }
    }
  })
  expect(
    oneTurnSessionRequest(
      {
        purpose: 'commit-message',
        provider: 'hatfield',
        prompt: '',
        model: '',
        effort: '',
        diff: async () => ''
      },
      '/repo',
      []
    ).systemPrompt?.mode
  ).toBe('append')
})

it('reports a brief stopped by a settings change before its prompt apart from one the user stopped', async () => {
  const turn = {
    purpose: 'attention-brief',
    provider: 'hatfield',
    prompt: BRIEF_PROMPT,
    model: MODEL,
    effort: 'low'
  } as const
  const settingsChange = new AbortController()
  settingsChange.abort()
  await expect(
    runOneTurn(
      { command: replayed('commit-message'), cwd },
      turn,
      new AbortController().signal,
      settingsChange.signal
    )
  ).rejects.toBeInstanceOf(SetupStopped)
  const stopped = new AbortController()
  stopped.abort()
  await expect(
    runOneTurn(
      { command: replayed('commit-message'), cwd },
      turn,
      stopped.signal,
      settingsChange.signal
    )
  ).resolves.toEqual({ stopReason: 'cancelled', text: '' })
})

it('holds a brief to the model and effort chosen: empty is Hatfield’s default, anything else must be offered and applied', async () => {
  // Hatfield's own options once switched to MODEL, read from its genuine recording.
  const { options } = await agentConfigOptions(
    { command: replayed('commit-message-options'), cwd },
    'hatfield',
    MODEL,
    new AbortController().signal
  )
  const check =
    (provider: 'claude' | 'hatfield', configId: ChatConfigId, value: string, applied: boolean) =>
    () =>
      requireBriefSetting(provider, options, configId, value, applied)
  // Nothing to set: Hatfield stays on its default.
  expect(check('hatfield', 'model', '', true)).not.toThrow()
  expect(check('hatfield', 'effort', '', true)).not.toThrow()
  // Offered, and current once set.
  expect(check('hatfield', 'model', MODEL, false)).not.toThrow()
  expect(check('hatfield', 'model', MODEL, true)).not.toThrow()
  expect(check('hatfield', 'effort', 'low', false)).not.toThrow()
  expect(check('hatfield', 'effort', 'high', true)).not.toThrow()
  // Offered but not what the session reports running: MODEL runs on high effort.
  expect(check('hatfield', 'effort', 'low', true)).toThrow(
    'Hatfield can’t run on the chat effort chosen in Settings, so nothing was sent.'
  )
  // Not offered for MODEL, though Hatfield's default model offers it.
  expect(check('hatfield', 'effort', 'medium', false)).toThrow(
    'Hatfield can’t run on the chat effort chosen in Settings, so nothing was sent.'
  )
  expect(check('hatfield', 'model', 'acme/not-offered', false)).toThrow(TurnRefused)
  // Claude Code's settings always name a value: empty is no default.
  expect(check('claude', 'model', '', false)).toThrow(
    'Claude Code can’t run on the chat model chosen in Settings, so nothing was sent.'
  )
})

it('stops an options read that Hatfield never answers, and its agent exits', async () => {
  // The recording up to the first request: the agent never answers it.
  const recorded = parseCassette(
    await readFile(join(fixtures, 'hatfield', 'commit-message-options.jsonl'), 'utf8')
  )
  const silent = join(work, 'silent.jsonl')
  await writeFile(silent, serializeCassette(recorded.header, recorded.entries.slice(0, 1)))
  const controller = new AbortController()
  const read = agentConfigOptions(
    { command: replayed(silent), cwd },
    'hatfield',
    MODEL,
    controller.signal
  )
  controller.abort()
  await expect(read).rejects.toThrow('Stopped.')
  // Resolves only once the stopped agent has exited.
  await agentsStopped()
})

it("puts git's error in place of a diff it can't give, and keeps the other files' diffs", async () => {
  makeCommitMessageRepo(cwd)
  const context = await commitMessageContext(cwd, { paths: [COMMIT_MESSAGE_PATH], amend: false })
  const outside = {
    path: '../outside.txt',
    from: null,
    kind: 'modified' as const,
    added: 1,
    deleted: 0
  }
  const diffs = await contextDiffs(
    cwd,
    { ...context, files: [...context.files, outside] },
    new AbortController().signal
  )
  expect(diffs).toMatch(/^<diffs>\n[^]*\n<\/diffs>$/)
  expect(diffs).toContain('+  return `Welcome back, ${name}!`')
  expect(diffs).toMatch(/\[\.\.\/outside\.txt: diff unavailable: fatal: .*outside repository/)
})

it('diffs at most 50 files, naming how many more are left out, and a stop ends the walk', async () => {
  makeCommitMessageRepo(cwd)
  const context = await commitMessageContext(cwd, { paths: [COMMIT_MESSAGE_PATH], amend: false })
  // Paths git has no changes for: each diff is empty, so only the file count can stop the walk.
  const unchanged = Array.from({ length: 52 }, (_, index) => ({
    path: `unchanged-${index}.txt`,
    from: null,
    kind: 'modified' as const,
    added: 0,
    deleted: 0
  }))
  const many = { ...context, files: [...context.files, ...unchanged] }
  expect(await contextDiffs(cwd, many, new AbortController().signal)).toContain(
    "[3 more files' diffs are left out.]"
  )
  expect(await contextDiffs(cwd, many, AbortSignal.abort())).toBe('<diffs>\n\n</diffs>')
})

const initializeAnswer = (systemPrompt?: SessionSystemPromptCapabilities): InitializeResponse => ({
  protocolVersion: 1,
  agentCapabilities: systemPrompt === undefined ? {} : { sessionCapabilities: { systemPrompt } }
})
const promising = (isolation: unknown): InitializeResponse =>
  initializeAnswer({ mode: { override: { _meta: { 'hatfield.isolation': isolation } } } })

it('takes Hatfield’s isolation promise only as {"version": 1} on its override mode', () => {
  expect(hatfieldIsolated(promising({ version: 1 }))).toBe(true)
  for (const refused of [
    initializeAnswer(),
    // Append only, as Hatfield v0.1.12 answers.
    initializeAnswer({}),
    initializeAnswer({ mode: { override: {} } }),
    initializeAnswer({ mode: { override: { _meta: {} } } }),
    // On the wrong level.
    initializeAnswer({ _meta: { 'hatfield.isolation': { version: 1 } }, mode: { override: {} } }),
    promising({ version: '1' }),
    promising({ version: 2 }),
    promising({ version: 1, tools: true }),
    promising(1),
    promising([1])
  ])
    expect(hatfieldIsolated(refused)).toBe(false)
})
