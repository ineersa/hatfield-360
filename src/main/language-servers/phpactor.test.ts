import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  absolutePath,
  executableOnPath,
  PHPACTOR_ARGS,
  PHPACTOR_VERSION_ARGS,
  phpactorEnvironment,
  phpactorVersionRefusal
} from './phpactor'

describe('executableOnPath', () => {
  // This test's own interpreter: a real executable, reached by its folder or a link to it.
  const name = basename(process.execPath)
  const folder = dirname(process.execPath)
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hatfield-phpactor-path-'))
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('finds an executable only through an absolute PATH entry, never one relative to a folder', async () => {
    const fromHere = relative(process.cwd(), folder) || '.'
    expect(await executableOnPath(name, fromHere)).toBeNull()
    expect(await executableOnPath(name, ['', fromHere, folder].join(delimiter))).toBe(
      join(folder, name)
    )
    expect(await executableOnPath(name, undefined)).toBeNull()
  })

  it('passes over a folder of that name, which X_OK alone lets through, and follows a link to a file', async () => {
    const folders = join(dir, 'folders')
    await mkdir(join(folders, name), { recursive: true })
    expect(await executableOnPath(name, folders)).toBeNull()
    expect(await executableOnPath(name, [folders, folder].join(delimiter))).toBe(join(folder, name))
    const linked = join(dir, 'linked')
    await mkdir(linked)
    await symlink(process.execPath, join(linked, name))
    expect(await executableOnPath(name, [folders, linked].join(delimiter))).toBe(join(linked, name))
  })
})

describe("Phpactor's command and environment", () => {
  it('starts the language server with the app config last: no project autoloader, tools or trust prompt', () => {
    const [subcommand, extra, ...rest] = PHPACTOR_ARGS
    expect(subcommand).toBe('language-server')
    expect(rest).toEqual([])
    expect(extra?.startsWith('--config-extra=')).toBe(true)
    expect(JSON.parse(extra?.slice('--config-extra='.length) ?? '')).toEqual({
      'language_server.enable_trust_check': false,
      'composer.enable': false,
      'language_server_phpstan.enabled': false,
      'language_server_psalm.enabled': false,
      'language_server_php_cs_fixer.enabled': false,
      'php_code_sniffer.enabled': false
    })
    expect(PHPACTOR_VERSION_ARGS).toEqual(['--version', '--no-ansi'])
  })

  it('runs with only PATH’s absolute folders and never inherits trust in every project', () => {
    const path = ['bin', '', '/usr/local/bin', '.', '/usr/bin', 'vendor/bin'].join(delimiter)
    expect(absolutePath(path)).toBe(['/usr/local/bin', '/usr/bin'].join(delimiter))
    expect(phpactorEnvironment(path)).toEqual({
      PHPACTOR_UNCONDITIONAL_TRUST: null,
      PATH: ['/usr/local/bin', '/usr/bin'].join(delimiter)
    })
    expect(absolutePath(undefined)).toBe('')
  })
})

describe('phpactorVersionRefusal', () => {
  it('accepts the trusted-config release and every one after it, as `--version` prints them', () => {
    expect(phpactorVersionRefusal('Phpactor 2025.10.17.0\n')).toBeNull()
    expect(phpactorVersionRefusal('Phpactor 2025.12.21.1\n')).toBeNull()
    expect(phpactorVersionRefusal('\nPhpactor 2026.11.22.0\r\n')).toBeNull()
    // Colours, should a build print them despite --no-ansi.
    expect(phpactorVersionRefusal('Phpactor \u001b[32m2026.05.30.2\u001b[39m\n')).toBeNull()
  })

  it('refuses an older release, naming it and why', () => {
    expect(phpactorVersionRefusal('Phpactor 2025.10.16.9\n')).toBe(
      "Phpactor 2025.10.16.9 is older than 2025.10.17.0, which loads a project's .phpactor.json without asking, so it wasn't started. Update Phpactor, then choose Recheck in Settings → Language servers."
    )
    expect(phpactorVersionRefusal('Phpactor 2024.03.09.0')).toContain(
      'Phpactor 2024.3.9.0 is older than 2025.10.17.0'
    )
  })

  it('refuses a version that is no release, without quoting what it printed', () => {
    const unknown =
      "Phpactor didn't report a release version (2025.10.17.0 or newer is needed), so it wasn't started. Install a Phpactor release, then choose Recheck in Settings → Language servers."
    for (const output of [
      'Phpactor dev-master',
      'Phpactor 2025.12.21.0-RC1',
      'Phpactor 2025.12.21',
      'Phpactor No version set (parsed as 1.0.0)',
      'Phpactor /home/someone/secret/path',
      'Other 2026.11.22.0',
      ''
    ]) {
      expect(phpactorVersionRefusal(output)).toBe(unknown)
    }
  })

  it('refuses a Phpactor that gave no answer', () => {
    expect(phpactorVersionRefusal(null)).toBe(
      "Phpactor didn't report its version, so it wasn't started. Check that `phpactor --version` works in a terminal, then choose Recheck in Settings → Language servers."
    )
  })
})
