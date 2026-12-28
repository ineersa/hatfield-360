import { spawn } from 'node:child_process'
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
  composePhpIniScanDir,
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

  it('allocates a private scope with an ini appending PHP’s scan directories', async () => {
    const scope = await allocate()
    expect((await stat(scope.root)).mode & 0o777).toBe(0o700)
    expect(await readFile(join(scope.iniDir, 'zz-hatfield-360-scope.ini'), 'utf8')).toBe(
      `sys_temp_dir="${scope.tempDir}"\n`
    )
    expect(composePhpIniScanDir(undefined, scope.iniDir)).toBe(`:${scope.iniDir}`)
    expect(composePhpIniScanDir('', scope.iniDir)).toBe(scope.iniDir)
    expect(composePhpIniScanDir('/custom/conf.d', scope.iniDir)).toBe(
      `/custom/conf.d:${scope.iniDir}`
    )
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

  it('keeps the scope until a forcibly exited fixture worker has exited', async () => {
    const scope = await allocate()
    const child = spawn(
      process.execPath,
      [
        '-e',
        'require("node:fs").writeFileSync(process.argv[1], "left");process.stdout.write("ready\\n");setInterval(() => {}, 1000)',
        join(scope.tempDir, 'phar-left.tmp')
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    try {
      let ready = ''
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.stdout.setEncoding('utf8').on('data', (data: string) => {
          ready += data
          if (ready.includes('ready')) resolve()
        })
      })
      expect(await readFile(join(scope.tempDir, 'phar-left.tmp'), 'utf8')).toBe('left')
      const exited = new Promise<NodeJS.Signals | null>((resolve) =>
        child.once('exit', (_code, signal) => resolve(signal))
      )
      if (child.pid === undefined) throw new Error('The fixture child has no PID.')
      process.kill(child.pid, 'SIGKILL')
      expect(await exited).toBe('SIGKILL')
      await releasePhpRuntimeScope(scope, { verified: 'tree-exited' })
      expect(
        await lstat(scope.root).then(
          () => true,
          () => false
        )
      ).toBe(false)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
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
