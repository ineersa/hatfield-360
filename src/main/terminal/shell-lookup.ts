import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute } from 'node:path'
import { expandHome } from './agent-shell-command'
import { defaultShell } from './default-shell'
import { terminalEnvironment } from './terminal-environment'

/** A login shell whose startup waits on something gives up, and the program counts as not found. */
const LOOKUP_TIMEOUT_MS = 15_000
const STARTUP_TIMEOUT_MS = 2_000

/** Spotlight and Finder launches don't inherit a shell's PATH. Leave shell launches alone. */
export async function restoreShellPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Promise<void> {
  if (platform !== 'darwin' || env['SHLVL']) return
  try {
    const shell = defaultShell(env, platform)
    const args = [...shell.args, '-ic', `printf '\\000%s\\000' "$PATH"`]
    const output = await shellOutput(shell.file, args, homedir(), STARTUP_TIMEOUT_MS, env)
    const path = pathFromShellOutput(output)
    if (path) env['PATH'] = path
  } catch {
    // A missing or unusable shell must not prevent the app from opening.
  }
}

/** Startup files can print too. Never let a project's working directory supply tools. */
export function pathFromShellOutput(output: string | null): string | undefined {
  const parts = output?.split('\0')
  if (parts?.length !== 3) return undefined
  return parts[1]?.split(delimiter).filter(isAbsolute).join(delimiter) || undefined
}

/**
 * Where the user's interactive shell finds `executable` from `cwd`, with the PATH its startup files
 * set (as agent and hunk terminals run it); null when it finds nothing.
 */
export async function findOnShellPath(executable: string, cwd: string): Promise<string | null> {
  const shell = defaultShell(process.env, process.platform)
  const fish = basename(shell.file) === 'fish'
  const args = [
    ...shell.args,
    '-ic',
    fish ? 'command -v -- $argv[1]' : 'command -v -- "$1"',
    fish ? '--' : 'hatfield-360',
    executable
  ]
  const output = await shellOutput(shell.file, args, cwd, LOOKUP_TIMEOUT_MS)
  return lookedUpPath(output?.trim().split('\n').at(-1)?.trim() ?? null)
}

/**
 * The executable a `command -v` line names: a path, or an alias's command (Claude's local install
 * adds `alias claude=~/.claude/local/claude`).
 */
export function lookedUpPath(line: string | null): string | null {
  const alias = line?.match(/^(?:alias\s+)?[^\s=/]+=(?<value>.+)$/)?.groups?.['value']
  const command = alias === undefined ? line : alias.replace(/^(['"])(.*)\1$/, '$2').split(/\s+/)[0]
  if (!command) return null
  const path = expandHome(command)
  return isAbsolute(path) ? path : null
}

/**
 * The output of an interactive shell lookup, or null when it fails. Its
 * stdin is closed, so a startup prompt gets EOF, and it's killed outright: an interactive shell
 * ignores SIGTERM.
 */
function shellOutput(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  env = process.env
): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      // Its own session, without the app's terminal: an interactive shell takes over the terminal's
      // foreground, and lookups running together could leave `pnpm dev` stopped in the background.
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: terminalEnvironment(env, { platform: process.platform, appVersion: '' })
    })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
    const timer = setTimeout(() => {
      // A startup script's children can hold stdout open even after the shell dies.
      child.kill('SIGKILL')
      child.stdout.destroy()
      resolve(null)
    }, timeoutMs)
    child.on('error', () => resolve(null))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? stdout : null)
    })
  })
}
