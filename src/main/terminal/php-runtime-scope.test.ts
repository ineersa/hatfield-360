import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  allocatePhpRuntimeScope,
  releasePhpRuntimeScope,
  type PhpRuntimeScope
} from './php-runtime-scope'

describe('PHP runtime scopes', () => {
  let base: string
  const scopes: PhpRuntimeScope[] = []

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-php-scope-')))
  })

  afterEach(async () => {
    for (const scope of scopes.splice(0)) {
      if (
        await lstat(scope.root).then(
          () => true,
          () => false
        )
      )
        await releasePhpRuntimeScope(scope, { verified: 'not-spawned' }).catch(() => undefined)
    }
    await rm(base, { recursive: true, force: true })
  })

  async function allocate(): Promise<PhpRuntimeScope> {
    const scope = await allocatePhpRuntimeScope(base)
    scopes.push(scope)
    return scope
  }

  it('allocates a private scope with a single ini setting PHP’s temp folder', async () => {
    const scope = await allocate()
    expect((await stat(scope.root)).mode & 0o777).toBe(0o700)
    expect(await readFile(join(scope.iniDir, 'zz-hatfield-360-scope.ini'), 'utf8')).toBe(
      `sys_temp_dir="${scope.tempDir}"\n`
    )
  })

  it('rejects a scope path containing a colon', async () => {
    const colonBase = join(base, 'with:colon')
    await mkdir(colonBase)
    await expect(allocatePhpRuntimeScope(colonBase)).rejects.toThrow('cannot contain')
    expect(await readdir(colonBase)).toEqual([])
  })

  it('removes only the scope whose exit was verified, keeping parallel scopes intact', async () => {
    const first = await allocate()
    const second = await allocate()
    await writeFile(join(first.tempDir, 'phar-left.tmp'), 'first')
    await writeFile(join(second.tempDir, 'phar-left.tmp'), 'second')

    await releasePhpRuntimeScope(first, { verified: 'tree-exited' })
    expect(
      await lstat(first.root).then(
        () => true,
        () => false
      )
    ).toBe(false)
    expect(await readFile(join(second.tempDir, 'phar-left.tmp'), 'utf8')).toBe('second')

    await releasePhpRuntimeScope(second, { verified: 'tree-exited' })
    expect(
      await lstat(second.root).then(
        () => true,
        () => false
      )
    ).toBe(false)
  })

  it('releases a scope whose launch proved no process started', async () => {
    const scope = await allocate()
    await releasePhpRuntimeScope(scope, { verified: 'not-spawned' })
    expect(
      await lstat(scope.root).then(
        () => true,
        () => false
      )
    ).toBe(false)
  })

  it('refuses an unverified or substituted scope and leaves everything it points at intact', async () => {
    const unknown = await allocate()
    await expect(releasePhpRuntimeScope(unknown, { verified: 'unknown' })).rejects.toThrow(
      'not verified as exited'
    )
    expect((await lstat(unknown.root)).isDirectory()).toBe(true)

    const swapped = await allocate()
    const outside = join(base, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep'), 'keep')
    const original = join(base, 'original')
    await rename(swapped.root, original)
    await symlink(outside, swapped.root)
    await expect(releasePhpRuntimeScope(swapped, { verified: 'tree-exited' })).rejects.toThrow(
      'no longer ours'
    )
    expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('keep')
    expect((await lstat(swapped.root)).isSymbolicLink()).toBe(true)

    const replaced = await allocate()
    const previous = join(base, 'previous')
    await rename(replaced.root, previous)
    await mkdir(replaced.root)
    await writeFile(join(replaced.root, 'keep'), 'keep')
    await expect(releasePhpRuntimeScope(replaced, { verified: 'tree-exited' })).rejects.toThrow(
      'no longer ours'
    )
    expect(await readdir(replaced.root)).toEqual(['keep'])
  })
})
