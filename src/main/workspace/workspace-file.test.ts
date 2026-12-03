import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  copyInstructionsFile,
  defaultInstructionsFile,
  readWorkspaceFile,
  writeWorkspaceFile,
  writeWorkspaceFileKeepingOptions
} from './workspace-file'

let folder: string
let file: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'workspace-file-'))
  file = join(folder, 'team.hatfield-workspace')
})
afterEach(() => rm(folder, { recursive: true, force: true }))

describe('workspace map file path', () => {
  it('defaults to <name>.workspace.md beside the workspace file', async () => {
    await writeWorkspaceFile(file, { folders: [] })
    expect(await readWorkspaceFile(file)).toEqual({ status: 'ok', folders: [] })
    expect(defaultInstructionsFile(file)).toBe(join(folder, 'team.workspace.md'))
  })

  it('stores a map file beside the workspace relative to it and reads it back absolute', async () => {
    await writeWorkspaceFile(file, { folders: [], instructions: join(folder, 'docs', 'map.md') })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ instructions: 'docs/map.md' })
    expect(await readWorkspaceFile(file)).toEqual({
      status: 'ok',
      folders: [],
      instructions: join(folder, 'docs', 'map.md')
    })
  })

  it("ignores a map path outside the workspace file's folder or not a .md file", async () => {
    for (const instructions of ['../outside.md', '/etc/passwd.md', 'docs/.bashrc', 'map.txt']) {
      await writeFile(file, JSON.stringify({ version: 1, folders: [], instructions }))
      expect(await readWorkspaceFile(file)).toEqual({ status: 'ok', folders: [] })
    }
  })

  it('ignores an empty or non-text path, falling back to the default', async () => {
    await writeFile(file, '{"version":1,"folders":[],"instructions":""}')
    expect(await readWorkspaceFile(file)).toEqual({ status: 'ok', folders: [] })
    await writeFile(file, '{"version":1,"folders":[],"instructions":7}')
    expect(await readWorkspaceFile(file)).toEqual({ status: 'ok', folders: [] })
  })
})

describe('copyInstructionsFile', () => {
  it('gives the copy its own map file, never replacing one already there', async () => {
    const source = join(folder, 'source.workspace.md')
    const copy = join(folder, 'copy.workspace.md')
    await writeFile(source, 'map')
    await copyInstructionsFile(source, copy)
    await writeFile(source, 'changed')
    expect(await readFile(copy, 'utf8')).toBe('map')
    await copyInstructionsFile(source, copy)
    expect(await readFile(copy, 'utf8')).toBe('map')
  })

  it('does nothing when the source workspace has no map file', async () => {
    await copyInstructionsFile(join(folder, 'none.md'), join(folder, 'copy.workspace.md'))
    await expect(readFile(join(folder, 'copy.workspace.md'))).rejects.toThrow('ENOENT')
  })
})

describe('language server options', () => {
  it("keep the block as the user wrote it through the app's own saves, and drop one that isn't an object", async () => {
    const languageServers = { Go: { settings: { gopls: { staticcheck: true } } } }
    await writeFile(file, JSON.stringify({ version: 1, folders: [], languageServers }))
    const read = await readWorkspaceFile(file)
    if (read.status !== 'ok') throw new Error('Expected the workspace to read')
    await writeWorkspaceFile(file, { ...read, folders: [{ path: folder, kind: 'folder' }] })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ languageServers })

    await writeFile(file, JSON.stringify({ version: 1, folders: [], languageServers: ['Go'] }))
    expect(await readWorkspaceFile(file)).toEqual({ status: 'ok', folders: [] })
  })
  it("keeps the block the file has now through the app's next save, over the one read at open", async () => {
    const opened = { Go: { settings: { gopls: { staticcheck: true } } } }
    await writeFile(file, JSON.stringify({ version: 1, folders: [], languageServers: opened }))
    const read = await readWorkspaceFile(file)
    if (read.status !== 'ok') throw new Error('Expected the workspace to read')
    // The user edits the block by hand while the workspace is open.
    const edited = { Go: { settings: { gopls: { staticcheck: false } } } }
    await writeFile(file, JSON.stringify({ version: 1, folders: [], languageServers: edited }))
    const kept = await writeWorkspaceFileKeepingOptions(file, {
      ...read,
      folders: [{ path: folder, kind: 'folder' }]
    })
    expect(kept).toEqual(edited)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      folders: [{ path: '.', kind: 'folder' }],
      languageServers: edited
    })
    // Removed by hand, it stays removed.
    await writeFile(file, JSON.stringify({ version: 1, folders: [] }))
    expect(await writeWorkspaceFileKeepingOptions(file, read)).toBeUndefined()
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toHaveProperty('languageServers')
  })
})
