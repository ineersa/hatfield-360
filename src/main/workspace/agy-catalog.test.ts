import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test } from 'vitest'
import { listAgyCatalog } from './agy-catalog'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

type Row = {
  id: string
  title?: string
  preview?: string
  workspaces: string[]
  modified: string
  parent?: string
}

function writeSummaries(dataDir: string, rows: Row[]): void {
  const database = new DatabaseSync(join(dataDir, 'conversation_summaries.db'))
  // The columns AGY 1.5's summary index has that the catalog reads.
  database.exec(`CREATE TABLE conversation_summaries (
    conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT "", preview text NOT NULL DEFAULT "",
    last_modified_time datetime NOT NULL, workspace_uris text NOT NULL,
    parent_conversation_id text NOT NULL DEFAULT "", nesting_depth integer NOT NULL DEFAULT 0,
    last_user_input_time datetime NOT NULL)`)
  const insert = database.prepare(
    'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
  for (const row of rows)
    insert.run(
      row.id,
      row.title ?? '',
      row.preview ?? '',
      row.modified,
      JSON.stringify(row.workspaces.map((path) => pathToFileURL(path).href)),
      row.parent ?? '',
      row.parent ? 1 : 0,
      '0001-01-01 00:00:00+00:00'
    )
  database.close()
}

const folder = (path: string) => ({
  kind: 'project' as const,
  path,
  missing: false,
  name: 'project',
  multiRepo: false,
  excluded: []
})

test("lists the workspace's own AGY conversations, newest first, leaving out subagents and old ones", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-catalog-')))
  roots.push(root)
  const project = join(root, 'project')
  const linked = join(root, 'linked')
  const data = join(root, 'antigravity-cli')
  await mkdir(project)
  await mkdir(data)
  await symlink(project, linked)
  writeSummaries(data, [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Port the extension',
      workspaces: [project, join(root, 'extra')],
      modified: '2025-02-06 10:00:00.123456789+00:00'
    },
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      preview: 'Fix the test\nwith details',
      workspaces: [project],
      modified: '2025-02-07 10:00:00+00:00'
    },
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      title: 'Elsewhere',
      workspaces: [join(root, 'unrelated')],
      modified: '2025-02-07 10:00:00+00:00'
    },
    {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      title: 'A subagent',
      workspaces: [project],
      modified: '2025-02-07 10:00:00+00:00',
      parent: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      title: 'Last year',
      workspaces: [project],
      modified: '2024-01-01 10:00:00+00:00'
    }
  ])
  const now = Date.parse('2025-02-08T00:00:00Z')
  const listed = await listAgyCatalog([folder(linked)], [], data, now)
  expect(listed).toEqual([
    {
      provider: 'agy',
      providerSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      project: linked,
      cwd: project,
      title: 'Fix the test',
      branch: null,
      lastModified: Date.parse('2025-02-07T10:00:00Z')
    },
    {
      provider: 'agy',
      providerSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      project: linked,
      cwd: project,
      title: 'Port the extension',
      branch: null,
      lastModified: Date.parse('2025-02-06T10:00:00.123Z')
    }
  ])
  const old = 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE'
  expect(await listAgyCatalog([folder(project)], [], data, now, old)).toEqual([])
  expect(
    (await listAgyCatalog([folder(project)], [], data, now, old, true)).map(
      (entry) => entry.providerSessionId
    )
  ).toEqual(['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'])
})

test('lists nothing before AGY has saved a conversation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agy-catalog-'))
  roots.push(root)
  expect(await listAgyCatalog([folder(root)], [], join(root, 'antigravity-cli'))).toEqual([])
})

test("reads each folder's own AGY data when the profile's HOME is relative", async () => {
  const root = await mkdtemp(join(tmpdir(), 'agy-catalog-'))
  roots.push(root)
  const first = join(root, 'first')
  const second = join(root, 'second')
  for (const project of [first, second]) {
    await mkdir(join(project, '.agent-home', '.gemini', 'antigravity-cli'), { recursive: true })
  }
  writeSummaries(join(first, '.agent-home', '.gemini', 'antigravity-cli'), [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'First folder',
      workspaces: [first],
      modified: '2025-02-06 10:00:00+00:00'
    }
  ])
  writeSummaries(join(second, '.agent-home', '.gemini', 'antigravity-cli'), [
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      title: 'Second folder',
      workspaces: [second],
      modified: '2025-02-07 10:00:00+00:00'
    }
  ])
  const listed = await listAgyCatalog(
    [folder(first), folder(second)],
    [],
    join('.agent-home', '.gemini', 'antigravity-cli'),
    Date.parse('2025-02-08T00:00:00Z')
  )
  expect(listed.map((entry) => [entry.title, entry.project])).toEqual([
    ['Second folder', second],
    ['First folder', first]
  ])
})
