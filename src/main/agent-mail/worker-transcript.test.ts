import {
  appendFile,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readHatfieldReply, readWorkerTranscript } from './worker-transcript'
import { readPage } from './worker-reading'

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})
async function transcript(provider: 'claude' | 'hatfield', source: string | Buffer) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'h360-transcript-')))
  directories.push(root)
  const cwd = join(root, 'project')
  const config = join(root, 'config')
  const path =
    provider === 'claude'
      ? join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), '42.jsonl')
      : join(cwd, '.hatfield', 'sessions', '42', 'events.jsonl')
  await mkdir(cwd, { recursive: true })
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, source)
  return { cwd, config, path }
}
const claudeText =
  '{"sessionId":"42","message":{"role":"user","content":"Fix it"}}\n{"sessionId":"42","message":{"role":"user","content":[{"type":"tool_result","content":"secret output"}]}}\n{"sessionId":"42","message":{"role":"assistant","content":"Fixed it"}}\n'

it('pages Claude records newest first without tool output or changing the source', async () => {
  const { cwd, config, path } = await transcript('claude', claudeText)
  const first = await readWorkerTranscript(path, 'claude', '42', cwd, false, undefined, 5, config)
  const rest = await readWorkerTranscript(
    path,
    'claude',
    '42',
    cwd,
    false,
    first?.nextCursor ?? undefined,
    4000,
    config
  )
  expect(first?.content).toBe('{"rol')
  expect((first?.content ?? '') + (rest?.content ?? '')).toBe(
    '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n'
  )
  expect(rest?.incomplete).toBe(false)
  expect(await readFile(path, 'utf8')).toBe(claudeText)
})

it('invalidates a transcript cursor when omitted tool records change the source', async () => {
  const { cwd, config, path } = await transcript('claude', claudeText)
  const first = await readWorkerTranscript(path, 'claude', '42', cwd, false, undefined, 5, config)
  await appendFile(
    path,
    '{"sessionId":"42","message":{"role":"user","content":[{"type":"tool_result","content":"new output"}]}}\n'
  )
  expect(
    await readWorkerTranscript(
      path,
      'claude',
      '42',
      cwd,
      false,
      first?.nextCursor ?? undefined,
      4000,
      config
    )
  ).toBeNull()
})

async function readMovedClaude(place: (config: string, folder: string) => string) {
  const { cwd, config, path } = await transcript('claude', claudeText)
  const moved = place(config, dirname(path))
  await mkdir(dirname(moved), { recursive: true })
  await rename(path, moved)
  return (await readWorkerTranscript(moved, 'claude', '42', cwd, false, undefined, 4000, config))
    ?.content
}

it('reads a Claude transcript kept under the name of a worktree that is gone', async () => {
  expect(
    await readMovedClaude((config) => join(config, 'projects', '-worktrees-issue-1', '42.jsonl'))
  ).toBe(
    '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n'
  )
})

it("refuses another Claude session's file", async () => {
  expect(await readMovedClaude((_config, folder) => join(folder, '43.jsonl'))).toBe(
    'Transcript location does not match the worker session.'
  )
})

it('refuses a Claude file outside the projects folder', async () => {
  expect(await readMovedClaude((config) => join(config, 'backups', 'project', '42.jsonl'))).toBe(
    'Transcript location does not match the worker session.'
  )
})

it('refuses a Claude file nested below a project folder', async () => {
  expect(await readMovedClaude((_config, folder) => join(folder, 'subagents', '42.jsonl'))).toBe(
    'Transcript location does not match the worker session.'
  )
})

it('refuses a Claude transcript link that leaves the data folder', async () => {
  const { cwd, config, path } = await transcript('claude', claudeText)
  const outside = join(dirname(config), 'elsewhere', 'projects', 'project', '42.jsonl')
  await mkdir(dirname(outside), { recursive: true })
  await rename(path, outside)
  await symlink(outside, path)
  expect(
    (await readWorkerTranscript(path, 'claude', '42', cwd, false, undefined, 4000, config))?.content
  ).toBe('Transcript location does not match the worker session.')
})

it('reads committed history before an incomplete UTF-8 tail and marks it incomplete', async () => {
  const { cwd, config, path } = await transcript(
    'claude',
    Buffer.concat([Buffer.from(claudeText), Buffer.from([0xf0, 0x9f])])
  )
  const result = await readWorkerTranscript(
    path,
    'claude',
    '42',
    cwd,
    false,
    undefined,
    4000,
    config
  )
  expect(result?.content).toBe(
    '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n'
  )
  expect(result?.incomplete).toBe(true)
})

it('never returns malformed record fragments in a diagnostic', async () => {
  const { cwd, config, path } = await transcript('claude', '{"content": SECRET-TOOL-OUTPUT}\n')
  expect(
    (await readWorkerTranscript(path, 'claude', '42', cwd, false, undefined, 4000, config))?.content
  ).toBe('Transcript unavailable or malformed.')
})

const hatfieldText =
  '{"run_id":"42","seq":1,"turn_no":2,"type":"turn_advanced","payload":{}}\n{"run_id":"42","seq":2,"turn_no":2,"type":"agent_command_applied","payload":{"kind":"follow_up","text":"Please fix"}}\n{"run_id":"42","seq":3,"turn_no":2,"type":"llm_step_completed","payload":{"assistant_message":{"role":"assistant","content":[{"type":"text","text":"prefix-A"}]}}}\n{"run_id":"42","seq":4,"turn_no":2,"type":"agent_end","payload":{"reason":"completed"}}\n{"run_id":"42","seq":5,"turn_no":3,"type":"turn_advanced","payload":{"resumes_execution":true}}\n{"run_id":"42","seq":6,"turn_no":3,"type":"llm_step_completed","payload":{"assistant_message":{"role":"assistant","content":[{"type":"text","text":"prefix-B"}]}}}\n{"run_id":"42","seq":7,"turn_no":3,"type":"agent_end","payload":{"reason":"completed"}}\n'

it('binds Hatfield replies to exact persisted opening sequences, not response prefixes', async () => {
  const { cwd, path } = await transcript('hatfield', hatfieldText)
  expect((await readHatfieldReply(path, '42', cwd, '1'))?.text).toBe('prefix-A')
  expect((await readHatfieldReply(path, '42', cwd, '5'))?.text).toBe('prefix-B')
  expect(await readHatfieldReply(path, '42', cwd, '2')).toBeNull()
})

it('does not recover a reply across a resumed execution with a missing terminal record', async () => {
  const source = hatfieldText
    .split('\n')
    .filter((line) => !line.includes('"seq":4'))
    .join('\n')
  const { cwd, path } = await transcript('hatfield', source)
  expect(await readHatfieldReply(path, '42', cwd, '1')).toBeNull()
})

it('invalidates recovered reply cursors when the source generation changes', async () => {
  const { cwd, path } = await transcript('hatfield', hatfieldText)
  const before = await readHatfieldReply(path, '42', cwd, '1')
  const first = readPage('reply', before?.text ?? '', undefined, 3, 8, before?.generation)
  await appendFile(path, '\n')
  const after = await readHatfieldReply(path, '42', cwd, '1')
  expect(
    readPage('reply', after?.text ?? '', first?.nextCursor ?? undefined, 3, 8, after?.generation)
  ).toBeNull()
})

it('refuses Hatfield transcript paths belonging to another project', async () => {
  const { cwd, path } = await transcript('hatfield', hatfieldText)
  const other = join(cwd, 'other')
  await mkdir(other)
  expect((await readWorkerTranscript(path, 'hatfield', '42', other, false))?.content).toBe(
    'Transcript location does not match the worker session.'
  )
})

it('includes applied Hatfield follow-up prompts in the transcript', async () => {
  const { cwd, path } = await transcript('hatfield', hatfieldText)
  expect((await readWorkerTranscript(path, 'hatfield', '42', cwd, false))?.content).toBe(
    '{"role":"assistant","text":"prefix-B","turn":"3"}\n{"role":"assistant","text":"prefix-A","turn":"2"}\n{"role":"user","text":"Please fix","turn":"2"}\n'
  )
})

it('pages replies by Unicode scalars without splitting a surrogate pair', () => {
  const first = readPage('reply', 'Fixed 😀', undefined, 6)
  expect(first?.content).toBe('Fixed ')
  expect(readPage('reply', 'Fixed 😀', first?.nextCursor ?? undefined, 5)).toEqual({
    view: 'reply',
    content: '😀',
    totalLength: 7,
    incomplete: false,
    nextCursor: null
  })
})

const agySession = '7346ae7c-f1d4-49ff-87a4-882e09609712'
const agyText =
  '{"step_index":0,"type":"USER_INPUT","content":"<USER_REQUEST>\\nFix it\\n</USER_REQUEST>\\n<ADDITIONAL_METADATA>now</ADDITIONAL_METADATA>"}\n{"step_index":1,"type":"PLANNER_RESPONSE","thinking":"hidden","tool_calls":[{"name":"read_file","args":{"Path":"a.ts"}}]}\n{"step_index":2,"type":"GENERIC","content":"secret output"}\n{"step_index":3,"type":"PLANNER_RESPONSE","content":"Fixed it"}\n'

async function agyTranscript(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'h360-transcript-'))
  directories.push(root)
  const cwd = join(root, 'project')
  const data = join(root, 'antigravity-cli')
  const logs = join(data, 'brain', agySession, '.system_generated', 'logs')
  await mkdir(cwd, { recursive: true })
  await mkdir(logs, { recursive: true })
  for (const [name, text] of Object.entries(files)) await writeFile(join(logs, name), text)
  return { cwd, data, logs }
}

it('reads AGY user requests and replies newest first, with tool records only when asked', async () => {
  const { cwd, data, logs } = await agyTranscript({ 'transcript.jsonl': agyText })
  const path = join(logs, 'transcript.jsonl')
  const read = (tools: boolean) =>
    readWorkerTranscript(path, 'agy', agySession, cwd, tools, undefined, 4000, data)
  expect((await read(false))?.content).toBe(
    '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n'
  )
  expect((await read(true))?.content).toBe(
    '{"role":"assistant","text":"Fixed it","turn":null}\n{"role":"tool","text":"secret output","turn":null}\n{"role":"tool","text":"{\\"name\\":\\"read_file\\",\\"args\\":{\\"Path\\":\\"a.ts\\"}}","turn":null}\n{"role":"user","text":"Fix it","turn":null}\n'
  )
})

it('reads the untruncated AGY transcript when one sits beside the reported one', async () => {
  const { cwd, data, logs } = await agyTranscript({
    'transcript.jsonl': '{"type":"PLANNER_RESPONSE","content":"Fixed…"}\n',
    'transcript_full.jsonl': '{"type":"PLANNER_RESPONSE","content":"Fixed it all"}\n'
  })
  const result = await readWorkerTranscript(
    join(logs, 'transcript.jsonl'),
    'agy',
    agySession,
    cwd,
    false,
    undefined,
    4000,
    data
  )
  expect(result?.content).toBe('{"role":"assistant","text":"Fixed it all","turn":null}\n')
})

it('refuses AGY transcripts of another conversation or outside its data folder', async () => {
  const { cwd, data, logs } = await agyTranscript({ 'transcript.jsonl': agyText })
  const path = join(logs, 'transcript.jsonl')
  const other = 'a0000000-0000-4000-8000-000000000000'
  expect(
    (await readWorkerTranscript(path, 'agy', other, cwd, false, undefined, 4000, data))?.content
  ).toBe('Transcript location does not match the worker session.')
  expect(
    (await readWorkerTranscript(path, 'agy', agySession, cwd, false, undefined, 4000, cwd))?.content
  ).toBe('Transcript location does not match the worker session.')
})
