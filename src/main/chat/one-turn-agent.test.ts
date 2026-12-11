import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  COMMIT_MESSAGE_INSTRUCTIONS,
  COMMIT_MESSAGE_PATH,
  makeCommitMessageRepo
} from '../../../tests/fixtures/acp/commit-message-repo.mjs'
import {
  commitMessageContext,
  commitMessagePrompt,
  contextDiffs
} from '../git/commit-message-context'
import type { ChatAgentCommand } from './chat-agent-launch'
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
    HATFIELD_CHAT_CASSETTE: join(fixtures, 'hatfield', `${cassette}.jsonl`)
  }
})

it("reads Hatfield's models and the efforts of the chosen model, which differ from its default's", async () => {
  const options = await hatfieldConfigOptions(
    { command: replayed('commit-message-options'), cwd },
    MODEL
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
    { command: replayed('commit-message'), cwd, provider: 'hatfield' },
    {
      purpose: 'commit-message',
      prompt: `${commitMessagePrompt(context, COMMIT_MESSAGE_INSTRUCTIONS)}\n\n${await contextDiffs(cwd, context)}`,
      model: MODEL,
      effort: 'low',
      diff: () => Promise.reject(new Error('Hatfield is offered no file_diff tool'))
    },
    new AbortController().signal
  )
  expect(reply).toEqual({
    stopReason: 'end_turn',
    text: 'greeting: Say "Welcome back" instead of "Hello" in the greeting'
  })
})

it('refuses a Hatfield too old to take the system prompt', async () => {
  await expect(
    runOneTurn(
      { command: replayed('old'), cwd, provider: 'hatfield' },
      { purpose: 'hunk-answers', prompt: 'unused', model: '', effort: '' },
      new AbortController().signal
    )
  ).rejects.toThrow('Update Hatfield to v0.1.12 or later.')
})
