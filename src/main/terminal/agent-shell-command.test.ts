import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentShellCommand, expandHome } from './agent-shell-command'

describe('expandHome', () => {
  it('expands only ~ and a leading ~/', () => {
    expect(expandHome('~', '/home/me')).toBe('/home/me')
    expect(expandHome('~/bin/hatfield.phar', '/home/me')).toBe(
      join('/home/me', 'bin', 'hatfield.phar')
    )
  })

  it('keeps every other tilde and variable literal', () => {
    for (const literal of ['~user/x', 'a~/b', '--flag=~/x', '$HOME/x', '~~/x', 'x~']) {
      expect(expandHome(literal, '/home/me')).toBe(literal)
    }
  })
})

it('runs a profile with a home-relative script and keeps the startup quiet when asked', () => {
  const zsh = { file: '/bin/zsh', args: [] }
  const profile = { executable: 'php', args: ['~/bin/hatfield.phar', '~user'] }
  const quiet = agentShellCommand(profile, '/projects/app', zsh, {
    quietStartup: true,
    unsetEnv: ['ANTHROPIC_API_KEY']
  })
  expect(quiet.args.slice(1)).toEqual([
    'cd -- "$1" && shift && exec -- /usr/bin/env -u ANTHROPIC_API_KEY -- "$@" 1>&3 3>&- 0<&4 4<&-',
    'hatfield-360',
    '/projects/app',
    'php',
    expandHome('~/bin/hatfield.phar'),
    '~user'
  ])
  expect(agentShellCommand(profile, '/projects/app', zsh).args[1]).toBe(
    'cd -- "$1" && shift && exec -- "$@"'
  )
})

it('removes the variables at the program’s own exec, after cd, in Fish too', () => {
  const fish = { file: '/usr/bin/fish', args: [] }
  const profile = { executable: 'hatfield', args: [] }
  expect(
    agentShellCommand(profile, '/projects/app', fish, { unsetEnv: ['GH_TOKEN', 'GITHUB_TOKEN'] })
      .args[1]
  ).toBe('cd -- $argv[1]; and exec -- /usr/bin/env -u GH_TOKEN -u GITHUB_TOKEN -- $argv[2..-1]')
  expect(() =>
    agentShellCommand(profile, '/projects/app', fish, { unsetEnv: ['GH_TOKEN; true'] })
  ).toThrow('A variable to remove has an invalid name.')
})

it('starts a program whose path has "=" through a fixed sh, which env can’t take for an assignment', () => {
  const profile = { executable: '/opt/demo=wrapper', args: ['--flag'] }
  const zsh = { file: '/bin/zsh', args: [] }
  expect(agentShellCommand(profile, '/projects/app', zsh, { unsetEnv: ['GH_TOKEN'] }).args[1]).toBe(
    `cd -- "$1" && shift && exec -- /usr/bin/env -u GH_TOKEN -- /bin/sh -c 'exec "$@"' sh "$@"`
  )
  expect(
    agentShellCommand(
      profile,
      '/projects/app',
      { file: '/usr/bin/fish', args: [] },
      {
        unsetEnv: ['GH_TOKEN']
      }
    ).args[1]
  ).toBe(
    `cd -- $argv[1]; and exec -- /usr/bin/env -u GH_TOKEN -- /bin/sh -c 'exec "$@"' sh $argv[2..-1]`
  )
  // Without variables to remove there is no env, and nothing to mistake.
  expect(agentShellCommand(profile, '/projects/app', zsh).args[1]).toBe(
    'cd -- "$1" && shift && exec -- "$@"'
  )
})

describe.runIf(process.platform !== 'win32')('PHP ini scan directory at exec', () => {
  it('appends the scope only for the program, preserving unset, empty and custom shell values', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hatfield-ini-scan-'))
    try {
      const command = agentShellCommand(
        {
          executable: '/bin/sh',
          args: ['-c', 'printf "%s|%s" "$PHP_INI_SCAN_DIR" "$H360_PHP_SCOPE_INI_DIR"']
        },
        dir,
        { file: '/bin/bash', args: ['--noprofile', '--norc'] },
        { phpIniScanDir: '/scope/conf.d' }
      )
      const ran = (env: NodeJS.ProcessEnv) =>
        spawnSync(command.file, command.args, { env, encoding: 'utf8' }).stdout
      const unset = { ...process.env }
      delete unset.PHP_INI_SCAN_DIR
      delete unset.H360_PHP_SCOPE_INI_DIR
      expect(ran(unset)).toBe(':/scope/conf.d|/scope/conf.d')
      expect(ran({ ...process.env, PHP_INI_SCAN_DIR: '' })).toBe('/scope/conf.d|/scope/conf.d')
      expect(ran({ ...process.env, PHP_INI_SCAN_DIR: '/custom/conf.d' })).toBe(
        '/custom/conf.d:/scope/conf.d|/scope/conf.d'
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps the shell startup value for the program and leaves other shell children untouched', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hatfield-ini-rc-'))
    try {
      const childEnv = join(dir, 'child-env')
      const rc = join(dir, 'rc')
      await writeFile(
        rc,
        `export PHP_INI_SCAN_DIR=/from-rc\n/bin/sh -c 'printf "%s|%s" "$PHP_INI_SCAN_DIR" "$H360_PHP_SCOPE_INI_DIR" > ${JSON.stringify(childEnv)}'\n`
      )
      const command = agentShellCommand(
        {
          executable: '/bin/sh',
          args: ['-c', 'printf "%s|%s" "$PHP_INI_SCAN_DIR" "$H360_PHP_SCOPE_INI_DIR"']
        },
        dir,
        { file: '/bin/bash', args: ['--noprofile', '--rcfile', rc] },
        { phpIniScanDir: '/scope/conf.d' }
      )
      const env: NodeJS.ProcessEnv = { ...process.env, PHP_INI_SCAN_DIR: '/from-app' }
      delete env.H360_PHP_SCOPE_INI_DIR
      const result = spawnSync(command.file, command.args, { env, encoding: 'utf8' })
      expect(result.stdout).toBe('/from-rc:/scope/conf.d|/scope/conf.d')
      expect(await readFile(childEnv, 'utf8')).toBe('/from-rc|')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a PHP ini scan directory containing a colon', () => {
    expect(() =>
      agentShellCommand(
        { executable: 'php', args: [] },
        '/projects/app',
        { file: '/bin/zsh', args: [] },
        { phpIniScanDir: '/scope:bad' }
      )
    ).toThrow('cannot contain')
  })
})
