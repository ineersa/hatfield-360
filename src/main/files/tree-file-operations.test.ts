import {
  chmod,
  mkdir,
  mkdtemp,
  readlink,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  copyEntry,
  copyInEntry,
  createEntry,
  invalidEntryName,
  moveEntry,
  moveInto,
  transferEach,
  outermostPaths,
  renameEntry,
  resolveChangeableEntry
} from './tree-file-operations'

describe('invalidEntryName', () => {
  it('accepts ordinary names, dotfiles and spaces', () => {
    expect(invalidEntryName('a.ts')).toBeNull()
    expect(invalidEntryName('.env.local')).toBeNull()
    expect(invalidEntryName('my notes.md')).toBeNull()
  })

  it('refuses empty names, dot names and separators', () => {
    expect(invalidEntryName('  ')).toBe('A name is required')
    expect(invalidEntryName('..')).toBe('".." is not a valid name')
    expect(invalidEntryName('src/a.ts')).toBe('A name cannot contain / or \\')
    expect(invalidEntryName('a\\b')).toBe('A name cannot contain / or \\')
  })
})

// Symlinks need extra rights on Windows; the rules are the same there.
describe.skipIf(process.platform === 'win32')('changing tree entries', () => {
  let dir: string
  let root: string
  let outside: string

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'tree-ops-')))
    root = join(dir, 'app')
    outside = join(dir, 'outside')
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, '.worktrees', 'feature'), { recursive: true })
    await mkdir(outside)
    await writeFile(join(root, 'src', 'a.ts'), 'a')
    await writeFile(join(root, 'src', 'b.ts'), 'b')
    await writeFile(join(outside, 'secret.txt'), 's')
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('moves an entry to another folder inside the roots, never over one or out of them', async () => {
    await mkdir(join(root, 'lib'))
    const target = join(root, 'lib', 'a.ts')
    await expect(moveEntry(join(root, 'src', 'a.ts'), target, [root])).resolves.toBe(target)
    expect(await readFile(target, 'utf8')).toBe('a')
    expect(await readdir(join(root, 'src'))).toEqual(['b.ts'])

    await expect(moveEntry(join(root, 'src', 'b.ts'), target, [root])).rejects.toThrow(
      'a.ts already exists'
    )
    await symlink(outside, join(root, 'outside-link'))
    for (const away of [join(outside, 'b.ts'), join(root, 'outside-link', 'b.ts')]) {
      await expect(moveEntry(join(root, 'src', 'b.ts'), away, [root])).rejects.toThrow(
        'is not a folder in the workspace'
      )
    }
    expect(await readdir(outside)).toEqual(['secret.txt'])
  })

  it('resolves an entry inside a root', async () => {
    const path = join(root, 'src', 'a.ts')
    await expect(resolveChangeableEntry(path, [root])).resolves.toBe(path)
  })

  it('refuses a root, a folder holding a worktree root, and paths outside the roots', async () => {
    const worktree = join(root, '.worktrees', 'feature')
    await expect(resolveChangeableEntry(root, [root])).rejects.toThrow(/workspace folder/)
    await expect(
      resolveChangeableEntry(join(root, '.worktrees'), [root, worktree])
    ).rejects.toThrow(/workspace folder/)
    await expect(resolveChangeableEntry(join(outside, 'secret.txt'), [root])).rejects.toThrow(
      'Not inside the workspace'
    )
    await expect(resolveChangeableEntry('src/a.ts', [root])).rejects.toThrow('absolute')
  })

  it('treats a link as the entry itself, and refuses paths reached through a linked folder', async () => {
    await symlink(join(outside, 'secret.txt'), join(root, 'secret-link'))
    await symlink(outside, join(root, 'outside-link'))
    await expect(resolveChangeableEntry(join(root, 'secret-link'), [root])).resolves.toBe(
      join(root, 'secret-link')
    )
    await expect(
      resolveChangeableEntry(join(root, 'outside-link', 'secret.txt'), [root])
    ).rejects.toThrow('Not inside the workspace')
  })

  it('renames within the folder and refuses to replace an existing entry', async () => {
    const renamed = await renameEntry(join(root, 'src', 'a.ts'), 'c.ts', [root])
    expect(renamed).toBe(join(root, 'src', 'c.ts'))
    expect((await readdir(join(root, 'src'))).toSorted()).toEqual(['b.ts', 'c.ts'])
    await expect(renameEntry(renamed, 'b.ts', [root])).rejects.toThrow('b.ts already exists')
    await expect(renameEntry(renamed, '../c.ts', [root])).rejects.toThrow('cannot contain')
  })
})

describe.skipIf(process.platform === 'win32')('createEntry', () => {
  let dir: string
  let root: string
  let outside: string

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'tree-create-')))
    root = join(dir, 'app')
    outside = join(dir, 'outside')
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(outside)
    await writeFile(join(root, 'src', 'a.ts'), 'a')
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('creates an empty file or a folder, with the folders a nested name holds', async () => {
    const file = await createEntry(root, 'lib/util/x.ts', 'file', [root])
    expect(file).toBe(join(root, 'lib', 'util', 'x.ts'))
    expect(await readFile(file, 'utf8')).toBe('')
    const folder = await createEntry(join(root, 'src'), 'parts', 'directory', [root])
    expect((await stat(folder)).isDirectory()).toBe(true)
    // An existing folder on the way is used as it is.
    await createEntry(root, 'src/b.ts', 'file', [root])
    expect((await readdir(join(root, 'src'))).toSorted()).toEqual(['a.ts', 'b.ts', 'parts'])
  })

  it('never replaces an entry and refuses invalid names', async () => {
    await expect(createEntry(root, 'src/a.ts', 'file', [root])).rejects.toThrow(
      'a.ts already exists'
    )
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe('a')
    await expect(createEntry(root, 'src', 'directory', [root])).rejects.toThrow(
      'src already exists'
    )
    await expect(createEntry(root, '../x.ts', 'file', [root])).rejects.toThrow('not a valid name')
    await expect(createEntry(root, 'a//b.ts', 'file', [root])).rejects.toThrow('A name is required')
    await expect(createEntry(root, 'src/a.ts/x.ts', 'file', [root])).rejects.toThrow(
      'a.ts is not a folder'
    )
  })

  it('creates nothing through a link that leads out of the workspace', async () => {
    await symlink(outside, join(root, 'out'))
    await expect(createEntry(root, 'out/x.ts', 'file', [root])).rejects.toThrow(
      'out is not a folder in the workspace'
    )
    await expect(createEntry(outside, 'x.ts', 'file', [root])).rejects.toThrow(
      'Not inside the workspace'
    )
    expect(await readdir(outside)).toEqual([])
  })
})

describe('outermostPaths', () => {
  it('drops what is inside another of the paths, and repeats', () => {
    expect(
      outermostPaths(['/w/a', '/w/a/b', '/w/a/b/c.ts', '/w/ab', '/w/d.ts', '/w/d.ts'])
    ).toEqual(['/w/a', '/w/ab', '/w/d.ts'])
  })
})

describe.skipIf(process.platform === 'win32')('moving and copying into a folder', () => {
  let dir: string
  let root: string
  let outside: string

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'tree-transfer-')))
    root = join(dir, 'app')
    outside = join(dir, 'outside')
    await mkdir(join(root, 'src', 'nested'), { recursive: true })
    await mkdir(join(root, 'lib'))
    await mkdir(outside)
    await writeFile(join(root, 'src', 'a.ts'), 'a')
    await writeFile(join(root, 'src', 'nested', 'n.ts'), 'n')
    await symlink('a.ts', join(root, 'src', 'link.ts'))
    await writeFile(join(outside, 'dropped.txt'), 'd')
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('copies a file and a folder tree, keeping links as links', async () => {
    await expect(copyEntry(join(root, 'src', 'a.ts'), join(root, 'lib'), [root])).resolves.toBe(
      join(root, 'lib', 'a.ts')
    )
    expect(await readFile(join(root, 'lib', 'a.ts'), 'utf8')).toBe('a')
    await expect(copyEntry(join(root, 'src'), join(root, 'lib'), [root])).resolves.toBe(
      join(root, 'lib', 'src')
    )
    expect(await readFile(join(root, 'lib', 'src', 'nested', 'n.ts'), 'utf8')).toBe('n')
    expect(await readlink(join(root, 'lib', 'src', 'link.ts'))).toBe('a.ts')
    await expect(copyEntry(join(root, 'src', 'link.ts'), join(root, 'lib'), [root])).resolves.toBe(
      join(root, 'lib', 'link.ts')
    )
    expect(await readlink(join(root, 'lib', 'link.ts'))).toBe('a.ts')
    // The original is left in place.
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe('a')
  })

  it('gives a copy the next free name, in its own folder too, and never replaces an entry', async () => {
    const source = join(root, 'src', 'a.ts')
    await expect(copyEntry(source, join(root, 'src'), [root])).resolves.toBe(
      join(root, 'src', 'a (1).ts')
    )
    await expect(copyEntry(source, join(root, 'src'), [root])).resolves.toBe(
      join(root, 'src', 'a (2).ts')
    )
    await expect(copyEntry(join(root, 'src', 'nested'), join(root, 'src'), [root])).resolves.toBe(
      join(root, 'src', 'nested (1)')
    )
    await writeFile(join(root, 'lib', 'a.ts'), 'kept')
    await expect(copyEntry(source, join(root, 'lib'), [root])).resolves.toBe(
      join(root, 'lib', 'a (1).ts')
    )
    expect(await readFile(join(root, 'lib', 'a.ts'), 'utf8')).toBe('kept')
  })

  it('moves into a folder under the same name, refusing a taken name and a folder into itself', async () => {
    await expect(moveInto(join(root, 'src', 'a.ts'), join(root, 'lib'), [root])).resolves.toBe(
      join(root, 'lib', 'a.ts')
    )
    await writeFile(join(root, 'src', 'a.ts'), 'other')
    await expect(moveInto(join(root, 'src', 'a.ts'), join(root, 'lib'), [root])).rejects.toThrow(
      'a.ts already exists'
    )
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe('other')
    expect(await readFile(join(root, 'lib', 'a.ts'), 'utf8')).toBe('a')
    for (const into of [join(root, 'src'), join(root, 'src', 'nested')]) {
      await expect(moveInto(join(root, 'src'), into, [root])).rejects.toThrow(
        "src can't be put inside itself"
      )
      await expect(copyEntry(join(root, 'src'), into, [root])).rejects.toThrow(
        "src can't be put inside itself"
      )
    }
    await expect(moveInto(root, join(root, 'lib'), [root])).rejects.toThrow(
      'is or holds a workspace folder'
    )
    await expect(copyEntry(join(root, 'lib'), outside, [root])).rejects.toThrow(
      'outside is not a folder in the workspace'
    )
    expect(await readdir(outside)).toEqual(['dropped.txt'])
  })

  it('leaves an entry moved into its own folder where it is', async () => {
    await expect(moveInto(join(root, 'src', 'a.ts'), join(root, 'src'), [root])).resolves.toBe(
      join(root, 'src', 'a.ts')
    )
    await expect(moveInto(join(root, 'src', 'nested'), join(root, 'src'), [root])).resolves.toBe(
      join(root, 'src', 'nested')
    )
    expect(await readdir(join(root, 'src'))).toEqual(['a.ts', 'link.ts', 'nested'])
    expect(await readFile(join(root, 'src', 'a.ts'), 'utf8')).toBe('a')
  })

  it("keeps a copied file's and folder's permissions", async () => {
    await chmod(join(root, 'src', 'a.ts'), 0o640)
    await chmod(join(root, 'src', 'nested'), 0o700)
    await copyEntry(join(root, 'src', 'a.ts'), join(root, 'lib'), [root])
    await copyEntry(join(root, 'src', 'nested'), join(root, 'lib'), [root])
    expect((await stat(join(root, 'lib', 'a.ts'))).mode & 0o777).toBe(0o640)
    expect((await stat(join(root, 'lib', 'nested'))).mode & 0o777).toBe(0o700)
    expect(await readFile(join(root, 'lib', 'nested', 'n.ts'), 'utf8')).toBe('n')
  })

  it('copies a dropped entry in from outside the roots, holding only the target to them', async () => {
    await expect(
      copyEntry(join(outside, 'dropped.txt'), join(root, 'lib'), [root])
    ).rejects.toThrow('Not inside the workspace')
    await expect(
      copyInEntry(join(outside, 'dropped.txt'), join(root, 'lib'), [root])
    ).resolves.toBe(join(root, 'lib', 'dropped.txt'))
    await expect(
      copyInEntry(join(outside, 'dropped.txt'), join(root, 'lib'), [root])
    ).resolves.toBe(join(root, 'lib', 'dropped (1).txt'))
    await expect(copyInEntry(join(outside, 'dropped.txt'), dir, [root])).rejects.toThrow(
      'is not a folder in the workspace'
    )
  })

  it('goes on past a failed entry and leaves out what a moved folder takes along', async () => {
    await writeFile(join(root, 'lib', 'a.ts'), 'taken')
    const result = await transferEach(
      [join(root, 'src', 'a.ts'), join(root, 'src', 'nested'), join(root, 'src', 'nested', 'n.ts')],
      (path) => moveInto(path, join(root, 'lib'), [root])
    )
    expect(result).toEqual({
      paths: [join(root, 'lib', 'nested')],
      failures: [{ path: join(root, 'src', 'a.ts'), message: 'a.ts already exists' }]
    })
    expect(await readFile(join(root, 'lib', 'nested', 'n.ts'), 'utf8')).toBe('n')
  })
})
