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
import type { ChatAgentCommand } from './chat-agent-launch'
import { agentsStopped } from './acp-agent-process'
import { hatfieldConfigOptions, runOneTurn } from './one-turn-agent'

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
  const options = await hatfieldConfigOptions(
    { command: replayed('commit-message-options'), cwd },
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

it('refuses an Attention brief on a Hatfield too old for its prompt, before any session or prompt', async () => {
  await expect(
    runOneTurn(
      { command: replayed('old'), cwd },
      {
        purpose: 'attention-brief',
        provider: 'hatfield',
        prompt: 'unused',
        model: '',
        effort: ''
      },
      new AbortController().signal
    )
  ).rejects.toThrow('Update Hatfield to v0.1.12 or later.')
})

it('stops an options read that Hatfield never answers, and its agent exits', async () => {
  // The recording up to the first request: the agent never answers it.
  const recorded = parseCassette(
    await readFile(join(fixtures, 'hatfield', 'commit-message-options.jsonl'), 'utf8')
  )
  const silent = join(work, 'silent.jsonl')
  await writeFile(silent, serializeCassette(recorded.header, recorded.entries.slice(0, 1)))
  const controller = new AbortController()
  const read = hatfieldConfigOptions({ command: replayed(silent), cwd }, MODEL, controller.signal)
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
