// Re-records every workspace chat cassette from real Claude Code (`pnpm record:chat-cassettes`).
// Needs a logged-in `claude` on your shell's PATH; `hatfield` records the Hatfield chat (`hatfield acp`,
// or HATFIELD_EXECUTABLE).
// Each session runs through the app's own ACP client, with the agent behind acp-tee.mjs.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { ChatEvent } from '../src/shared/chat-agent-api'
import { isPlainObject } from '../src/shared/plain-object'
import { ChatAgentSession } from '../src/main/chat/chat-agent'
import { agentConfigOptions, runOneTurn } from '../src/main/chat/one-turn-agent'
import {
  type ChatAgentCommand,
  chatAgentCommand,
  hatfieldAgentCommand,
  resolveClaude
} from '../src/main/chat/chat-agent-launch'
import { WorkspaceMapFile } from '../src/main/chat/workspace-map-file'
import {
  commitMessageContext,
  commitMessagePrompt,
  contextDiffs,
  contextFileDiff
} from '../src/main/git/commit-message-context'
import { normalize, serializeCassette } from '../tests/fixtures/acp/cassette.mjs'
import {
  COMMIT_MESSAGE_INSTRUCTIONS,
  COMMIT_MESSAGE_PATH,
  makeCommitMessageRepo
} from '../tests/fixtures/acp/commit-message-repo.mjs'

const root = resolve(import.meta.dirname, '..')
const fixtures = join(root, 'tests', 'fixtures', 'acp')
const require = createRequire(import.meta.url)
const adapterPackage = require.resolve('@agentclientprotocol/claude-agent-acp/package.json')
const adapterManifest: unknown = JSON.parse(await readFile(adapterPackage, 'utf8'))
const adapterVersion =
  isPlainObject(adapterManifest) && typeof adapterManifest.version === 'string'
    ? adapterManifest.version
    : 'unknown'

/** Drives one chat: a wait for the next event that matches, failing if the chat ends first. */
class Driver {
  private waiters: ((event: ChatEvent) => boolean)[] = []

  receive = (event: ChatEvent): void => {
    if (event.kind === 'error') console.error(`  agent error: ${event.message}`)
    this.waiters = this.waiters.filter((waiter) => !waiter(event))
  }

  next<E extends ChatEvent>(test: (event: ChatEvent) => event is E): Promise<E> {
    return new Promise((settle, reject) => {
      this.waiters.push((event) => {
        if (test(event)) settle(event)
        else if (event.kind === 'ended') reject(new Error('The chat ended early'))
        else return false
        return true
      })
    })
  }
}

/** Matches an event of this kind that passes `also`. */
const is =
  <K extends ChatEvent['kind']>(kind: K, also: (event: ChatEvent) => boolean = () => true) =>
  (event: ChatEvent): event is Extract<ChatEvent, { kind: K }> =>
    event.kind === kind && also(event)

type Script = (chat: ChatAgentSession, driver: Driver, cwd: string) => Promise<void>

/** The agent's command behind acp-tee.mjs, which logs both directions. */
const teed = (command: ChatAgentCommand, log: string): ChatAgentCommand => ({
  ...command,
  file: process.execPath,
  args: [join(fixtures, 'acp-tee.mjs'), log, command.file, ...command.args]
})

/** A recording's agent command: the adapter, logged. */
function teedCommand(claude: string, log: string): ChatAgentCommand {
  process.env.HATFIELD_CHAT_AGENT_SCRIPT = join(dirname(adapterPackage), 'dist', 'index.js')
  return teed(chatAgentCommand(claude, 'cassette'), log)
}

const turn = (driver: Driver) => driver.next(is('turn-end'))

/**
 * A reply naming files in prose, in every form the chat links, one that doesn't exist and an
 * absolute link into the project; tests/e2e/chat.spec.ts sends the same.
 */
const linksPrompt = (cwd: string): string =>
  [
    'Without using any tools, reply with exactly this text and nothing else:',
    '',
    `The greeting is in src/greeting.js:2:10 and is called from __src/main.js:1, 3__; the readme is **README.md**, see also \`src/greeting.js#L2-L3\` and [its last line](<${cwd}/src/greeting.js#L3>). There is no src/missing.js:4.`
  ].join('\n')

/** A red square, sent with IMAGE_PROMPT; tests/e2e/chat.spec.ts attaches the same. */
const IMAGE_FIXTURE = 'red-square.png'
const IMAGE_PROMPT = 'What colour is the attached image? Reply with one word.'

/** The scripted sessions, one cassette each; README.md describes what each must contain. */
const SCRIPTS: Record<string, Script> = {
  answer: async (chat, driver) => {
    chat.prompt(
      'Where is the greeting implemented? Reply in one sentence with a path:line reference.'
    )
    await turn(driver)
  },
  links: async (chat, driver, cwd) => {
    chat.prompt(linksPrompt(cwd))
    await turn(driver)
  },
  permission: async (chat, driver) => {
    await chat.setConfig('mode', 'default')
    chat.prompt('Create the file notes.txt containing the word hello, with the Write tool.')
    const request = await driver.next(is('permission'))
    const allow = request.options.find((option) => option.kind === 'allow_once')
    if (!allow) throw new Error('The permission request has no Allow option')
    chat.answerPermission(request.requestId, allow.optionId)
    await turn(driver)
  },
  cancel: async (chat, driver) => {
    chat.prompt('Use Bash to run exactly this command: sleep 20; echo finished')
    await driver.next(
      is('tool', (event) => event.kind === 'tool' && event.input?.includes('sleep 20') === true)
    )
    chat.stop()
    const end = await turn(driver)
    if (end.stopReason !== 'cancelled')
      throw new Error(`The turn ended ${end.stopReason}, not cancelled`)
  },
  map: async (chat, driver) => {
    // Both arrive in one go: wait for them together.
    const written = driver.next(is('map-written'))
    const ended = turn(driver)
    chat.generateMap()
    await written
    await ended
  },
  image: async (chat, driver) => {
    const data = (await readFile(join(fixtures, IMAGE_FIXTURE))).toString('base64')
    chat.prompt(IMAGE_PROMPT, [{ mediaType: 'image/png', data }])
    await turn(driver)
  },
  playbook: async (chat, driver) => {
    chat.prompt('Save this to the playbook: run the tests with npm test.')
    await turn(driver)
  }
}

/** The permission option of this kind, answered for the request. */
async function answer(chat: ChatAgentSession, driver: Driver, kind: string): Promise<void> {
  const request = await driver.next(is('permission'))
  const option = request.options.find((each) => each.kind === kind)
  if (!option) throw new Error(`The permission request has no ${kind} option`)
  chat.answerPermission(request.requestId, option.optionId)
}

/** The Hatfield chat (tests/e2e/chat.spec.ts): answer, effort change, deny, allow, cancel. */
const hatfieldChat: Script = async (chat, driver) => {
  await chat.setConfig('effort', 'low')
  chat.prompt(
    'Where is the greeting implemented? Reply in one sentence with a path:line reference.'
  )
  await turn(driver)
  // SafeGuard asks before a destructive command; the file doesn't exist, so allowing it is harmless.
  const remove = 'Use bash to run exactly this command once: rm -f notes.txt'
  chat.prompt(remove)
  await answer(chat, driver, 'reject_once')
  await turn(driver)
  chat.prompt(`${remove} (I changed my mind: allow it this time.)`)
  await answer(chat, driver, 'allow_once')
  await turn(driver)
  chat.prompt('Use bash to run exactly this command: sleep 20; echo finished')
  await driver.next(
    is('tool', (event) => event.kind === 'tool' && event.input?.includes('sleep 20') === true)
  )
  chat.stop()
  const end = await turn(driver)
  if (end.stopReason !== 'cancelled')
    throw new Error(`The turn ended ${end.stopReason}, not cancelled`)
}

/** The commit-message agent as Generate runs it: started for one message, for the checked greeting change. */
async function commitMessage(claude: string, cwd: string, log: string): Promise<void> {
  makeCommitMessageRepo(cwd)
  const context = await commitMessageContext(cwd, { paths: [COMMIT_MESSAGE_PATH], amend: false })
  let diffs = 0
  const reply = await runOneTurn(
    { command: teedCommand(claude, log), cwd },
    {
      purpose: 'commit-message',
      provider: 'claude',
      prompt: commitMessagePrompt(context, COMMIT_MESSAGE_INSTRUCTIONS),
      model: 'haiku',
      effort: 'low',
      diff: (path: string) => {
        diffs += 1
        return contextFileDiff(cwd, context, path)
      }
    },
    new AbortController().signal
  )
  if (reply.stopReason !== 'end_turn' || diffs === 0)
    throw new Error(`commit-message: ended ${reply.stopReason} after ${diffs} diffs: ${reply.text}`)
  process.stdout.write(`  message: ${reply.text}\n`)
}

/** Claude Code's options as Settings reads them for the workspace chat, never prompted. */
async function chatOptions(claude: string, cwd: string, log: string): Promise<void> {
  const options = await agentConfigOptions(
    { command: teedCommand(claude, log), cwd },
    'claude',
    'haiku',
    new AbortController().signal
  )
  if (options.length !== 2) throw new Error('chat-options: no model or effort option')
}

const HATFIELD_PROJECT_SETTINGS = [
  'extensions:',
  '  project_extensions: [Ineersa\\CodingAgent\\Extension\\Builtin\\SafeGuard\\SafeGuardExtension]',
  '  settings:',
  '    safe_guard: { allow_command_patterns: [], allow_destructive_in_paths: [] }',
  ''
].join('\n')

/** `hatfield` on your shell's PATH, or HATFIELD_EXECUTABLE (such as a source checkout's launcher). */
const HATFIELD = { executable: process.env.HATFIELD_EXECUTABLE ?? 'hatfield', args: [], env: {} }
/** The model the commit-message recordings choose, so the options show its own efforts. */
const HATFIELD_COMMIT_MODEL = 'zai/glm-5.3-flash'

/** Hatfield's commit message as Generate runs it: read-only, the diffs in the prompt. */
async function hatfieldCommitMessage(cwd: string, log: string): Promise<void> {
  makeCommitMessageRepo(cwd)
  const context = await commitMessageContext(cwd, { paths: [COMMIT_MESSAGE_PATH], amend: false })
  const reply = await runOneTurn(
    {
      command: teed(
        hatfieldAgentCommand(HATFIELD, cwd, 'cassette', undefined, ['--tools=read']),
        log
      ),
      cwd
    },
    {
      purpose: 'commit-message',
      provider: 'hatfield',
      prompt: `${commitMessagePrompt(context, COMMIT_MESSAGE_INSTRUCTIONS)}\n\n${await contextDiffs(cwd, context, new AbortController().signal)}`,
      model: HATFIELD_COMMIT_MODEL,
      effort: 'low',
      diff: () => Promise.reject(new Error('Hatfield has no file_diff tool'))
    },
    new AbortController().signal
  )
  if (reply.stopReason !== 'end_turn')
    throw new Error(`hatfield commit-message: ended ${reply.stopReason}: ${reply.text}`)
  process.stdout.write(`  message: ${reply.text}\n`)
}

/** The Settings probe: the options of a session on the chosen model, never prompted. */
async function hatfieldCommitOptions(cwd: string, log: string): Promise<void> {
  const options = await agentConfigOptions(
    {
      command: teed(
        hatfieldAgentCommand(HATFIELD, cwd, 'cassette', undefined, ['--tools=read']),
        log
      ),
      cwd
    },
    'hatfield',
    HATFIELD_COMMIT_MODEL,
    new AbortController().signal
  )
  process.stdout.write(
    `  efforts: ${options
      .find((option) => option.id === 'effort')
      ?.options.map((each) => each.value)
      .join(' ')}\n`
  )
}

/** A Hatfield recording, from `hatfield` on your shell's PATH, into hatfield/<name>.jsonl. */
async function recordHatfield(
  name: string,
  run: (cwd: string, log: string, work: string) => Promise<void>,
  keep: string[] = []
): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), `chat-cassette-hatfield-${name}-`))
  try {
    const cwd = join(work, 'repo')
    await cp(join(fixtures, 'repo'), cwd, { recursive: true })
    const log = join(work, 'log.jsonl')
    // Project settings, whatever the user's: SafeGuard asks before `rm`, even under /tmp.
    await mkdir(join(cwd, '.hatfield'))
    await writeFile(join(cwd, '.hatfield', 'settings.yaml'), HATFIELD_PROJECT_SETTINGS)
    await run(cwd, log, work)
    const entries = (await readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line))
    const version = execFileSync(HATFIELD.executable, ['--version'], { encoding: 'utf8' }).trim()
    const cassette = serializeCassette(
      { cassette: `hatfield-${name}`, adapter: version },
      normalize(entries, { cwd, home: homedir(), keep })
    )
    for (const path of [work, homedir()])
      if (cassette.includes(path)) throw new Error(`hatfield: the cassette still holds ${path}`)
    for (const update of keep)
      if (!cassette.includes(`"${update}"`)) throw new Error(`hatfield: no ${update} was recorded`)
    await writeFile(join(fixtures, 'hatfield', `${name}.jsonl`), cassette)
    process.stdout.write(`Recorded hatfield/${name}.jsonl (${entries.length} messages)\n`)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

async function record(
  name: string,
  script: Script | 'commit-message' | 'chat-options',
  claude: string
): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), `chat-cassette-${name}-`))
  try {
    const cwd = join(work, 'repo')
    await cp(join(fixtures, 'repo'), cwd, { recursive: true })
    const log = join(work, 'log.jsonl')
    if (script === 'commit-message') await commitMessage(claude, cwd, log)
    else if (script === 'chat-options') await chatOptions(claude, cwd, log)
    else await chatSession(() => teedCommand(claude, log), 'claude', cwd, work, script)
    const entries = (await readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line))
    const claudeVersion = execFileSync(claude, ['--version'], { encoding: 'utf8' }).trim()
    const cassette = serializeCassette(
      { cassette: name, adapter: adapterVersion, claude: claudeVersion },
      normalize(entries, { cwd, home: homedir() })
    )
    // A path left in would only match this machine and this run.
    for (const path of [work, homedir()])
      if (cassette.includes(path)) throw new Error(`${name}: the cassette still holds ${path}`)
    await writeFile(join(fixtures, `${name}.jsonl`), cassette)
    process.stdout.write(`Recorded ${name}.jsonl (${entries.length} messages)\n`)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** A chat session in the cassette project, driven by its script. */
async function chatSession(
  command: () => ChatAgentCommand,
  provider: 'claude' | 'hatfield',
  cwd: string,
  work: string,
  script: Script
): Promise<void> {
  const mapFile = new WorkspaceMapFile(join(work, 'map.workspace.md'))
  const driver = new Driver()
  const chat = new ChatAgentSession(
    {
      provider,
      command: async () => command(),
      cwd,
      additionalDirectories: [],
      mapFile,
      preferred: { model: 'haiku', effort: 'medium' }
    },
    driver.receive,
    () => undefined
  )
  const ready = driver.next(is('ready'))
  void chat.open()
  await ready
  await script(chat, driver, cwd)
  chat.end()
  await chat.exited()
}

/** Prompt templates Hatfield advertises as commands: one takes an argument, one doesn't. */
const HATFIELD_PROMPT_TEMPLATES = {
  'review.md':
    '---\ndescription: Review the staged changes\nargument-hint: <focus>\n---\nReview `git diff --cached`. Focus on $1.\n',
  'explain.md': '---\ndescription: Explain the code around the cursor\n---\nExplain this code.\n'
}

/** A chat that only opens: Hatfield advertises the project's prompt templates, then it ends. */
async function hatfieldCommands(cwd: string, log: string, work: string): Promise<void> {
  await mkdir(join(cwd, '.hatfield', 'prompts'))
  for (const [file, text] of Object.entries(HATFIELD_PROMPT_TEMPLATES))
    await writeFile(join(cwd, '.hatfield', 'prompts', file), text)
  await chatSession(
    () => teed(hatfieldAgentCommand(HATFIELD, cwd, 'cassette'), log),
    'hatfield',
    cwd,
    work,
    async () => undefined
  )
}

const only = process.argv.slice(2)
const HATFIELD_RECORDINGS: Record<
  string,
  (cwd: string, log: string, work: string) => Promise<void>
> = {
  chat: (cwd, log, work) =>
    chatSession(
      () => teed(hatfieldAgentCommand(HATFIELD, cwd, 'cassette'), log),
      'hatfield',
      cwd,
      work,
      hatfieldChat
    ),
  'commit-message': (cwd, log) => hatfieldCommitMessage(cwd, log),
  'commit-message-options': (cwd, log) => hatfieldCommitOptions(cwd, log),
  commands: hatfieldCommands
}
// `hatfield` records them all; `hatfield/<name>` one of them.
for (const [name, run] of Object.entries(HATFIELD_RECORDINGS))
  if (only.includes('hatfield') || only.includes(`hatfield/${name}`))
    await recordHatfield(name, run, name === 'commands' ? ['available_commands_update'] : [])
const all: [string, Script | 'commit-message' | 'chat-options'][] = [
  ...Object.entries(SCRIPTS),
  ['chat-options', 'chat-options'],
  ['commit-message', 'commit-message']
]
const sessions = all.filter(([name]) => only.length === 0 || only.includes(name))
const claude = sessions.length > 0 ? await resolveClaude({ executable: 'claude' }, root) : ''
for (const [name, script] of sessions) await record(name, script, claude)
