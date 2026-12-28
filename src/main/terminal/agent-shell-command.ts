import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { AgentProfile } from '../../shared/agent-api'
import { defaultShell, type ShellCommand } from './default-shell'

export class UnsupportedAgentShell extends Error {}

/** `~` or a leading `~/` as the home folder; everything else stays literal, as typed. */
export function expandHome(value: string, home = homedir()): string {
  if (value === '~') return home
  return value.startsWith('~/') ? join(home, value.slice(2)) : value
}

type AgentShellOptions = {
  /**
   * For a protocol on stdio: the caller starts the shell with `parkedStdio`'s `park`, so startup
   * files print to stderr and read nothing, and the program gets the real stdout and stdin back.
   */
  quietStartup?: boolean
  /**
   * Variables the program must not get. They are removed at the program's own exec, after the
   * startup files and the `cd` ran: a startup file may export them, make them readonly or set a
   * hook that exports them again on `cd`.
   */
  unsetEnv?: readonly string[]
  /**
   * Appends this directory to PHP_INI_SCAN_DIR at the program's own exec, preserving the shell's
   * effective value (unset, explicitly empty or custom) without changing the shell's own environment.
   */
  phpIniScanDir?: string
}

/**
 * Keeps the real stdout and stdin on spare descriptors while the shell's startup files run: `park`
 * goes before the shell's command line, `restore` after the program's words.
 */
export function parkedStdio(shell: ShellCommand): { park: ShellCommand; restore: string } {
  // Bash 3.2, macOS's, closes 3 and 4 when it starts as an interactive login shell, but not 20 and 21.
  const loginBash = basename(shell.file) === 'bash' && shell.args.includes('-l')
  const [out, input] = loginBash ? [20, 21] : [3, 4]
  // sh may be dash, which takes one digit only. Bash reads no startup file with both: -p skips BASH_ENV,
  // --norc the .bashrc it reads when stdin is a socket and SHLVL is unset, as in an app opened from Finder.
  const [file, flags] = loginBash ? [shell.file, ['--norc', '-pc']] : ['/bin/sh', ['-c']]
  return {
    park: {
      file,
      args: [...flags, `exec ${out}>&1 ${input}<&0 1>&2 0</dev/null; exec "$@"`, 'hatfield-360']
    },
    restore: ` 1>&${out} ${out}>&- 0<&${input} ${input}<&-`
  }
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** `env` at its fixed path, which no startup file's function, alias or PATH can stand in for. */
const ENV = '/usr/bin/env'

/**
 * `env` takes a command word with `=` in it for an assignment, even after `--`. Such a program is
 * started by a fixed, non-interactive `sh`, which reads no startup file and gets every word as an
 * argument, so it runs the path as it is.
 */
const LITERAL_EXEC = `/bin/sh -c 'exec "$@"' sh `

/** The words that start the program without the variables, as `env -u` does. */
function withoutVariables(names: readonly string[], executable: string): string {
  if (names.length === 0) return ''
  if (!names.every((name) => VARIABLE_NAME.test(name)))
    throw new Error('A variable to remove has an invalid name.')
  return `${ENV} ${names.map((name) => `-u ${name}`).join(' ')} -- ${executable.includes('=') ? LITERAL_EXEC : ''}`
}

/** Runs the program with the PHP ini scope appended only for it and its descendants, after shell rc files. */
const PHP_INI_SCAN_DIR_WRAPPER = `/bin/sh -c 'PHP_INI_SCAN_DIR="\${PHP_INI_SCAN_DIR-:}\${PHP_INI_SCAN_DIR:+:}$1"; H360_PHP_SCOPE_INI_DIR="$1"; export PHP_INI_SCAN_DIR H360_PHP_SCOPE_INI_DIR; shift; exec "$@"' sh `

/** The profile run through the user's interactive shell from `cwd`, so its startup files set PATH. */
export function agentShellCommand(
  profile: Pick<AgentProfile, 'executable' | 'args'>,
  cwd: string,
  shell = defaultShell(process.env, process.platform),
  { quietStartup = false, unsetEnv = [], phpIniScanDir }: AgentShellOptions = {}
): ShellCommand {
  const executable = expandHome(profile.executable)
  const args = profile.args.map((arg) => expandHome(arg))
  if (process.platform === 'win32') {
    const file =
      !isAbsolute(executable) && /[\\/]/.test(executable) ? resolve(cwd, executable) : executable
    return { file, args }
  }
  if (phpIniScanDir === '') throw new Error('A PHP ini scan directory cannot be empty.')
  if (phpIniScanDir?.includes(':')) throw new Error('A PHP ini scan directory cannot contain ":".')
  const restore = quietStartup ? parkedStdio(shell).restore : ''
  const wrapped = phpIniScanDir !== undefined
  const without = withoutVariables(unsetEnv, wrapped ? '/bin/sh' : executable)
  const program = wrapped ? `${without}${PHP_INI_SCAN_DIR_WRAPPER}` : without
  const extra = wrapped ? [phpIniScanDir] : []
  switch (basename(shell.file)) {
    case 'bash':
    case 'zsh':
      return {
        file: shell.file,
        args: [
          ...shell.args,
          '-ic',
          `cd -- "$1" && shift && exec -- ${program}"$@"${restore}`,
          'hatfield-360',
          cwd,
          ...extra,
          executable,
          ...args
        ]
      }
    case 'fish':
      return {
        file: shell.file,
        args: [
          ...shell.args,
          '-ic',
          `cd -- $argv[1]; and exec -- ${program}$argv[2..-1]${restore}`,
          '--',
          cwd,
          ...extra,
          executable,
          ...args
        ]
      }
    default:
      throw new UnsupportedAgentShell(
        'Agent profiles require Bash, Zsh or Fish as your default shell.'
      )
  }
}
