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
