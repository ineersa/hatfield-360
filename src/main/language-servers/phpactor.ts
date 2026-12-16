import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { PHPACTOR_MINIMUM } from '../../shared/language-server-settings-api'

const MINIMUM = PHPACTOR_MINIMUM
const MINIMUM_RELEASE = MINIMUM.split('.').map(Number)

const RECHECK = 'then choose Recheck in Settings → Language servers.'

export const PHPACTOR_MISSING = `phpactor isn't installed. Install it so \`phpactor\` is on the PATH the app starts with, ${RECHECK}`

/**
 * Phpactor's own config, applied over every other it reads: no project autoloader (`composer.enable`
 * includes it, running the project's code) and none of the project's tools. A project's
 * `.phpactor.json` loads only once the user trusts it themselves (`phpactor config:trust`); the app
 * never asks, so the page can't grant it.
 */
const PHPACTOR_CONFIG = {
  'language_server.enable_trust_check': false,
  'composer.enable': false,
  'language_server_phpstan.enabled': false,
  'language_server_psalm.enabled': false,
  'language_server_php_cs_fixer.enabled': false,
  'php_code_sniffer.enabled': false
}

/** The language server over stdio, with the app's config last. */
export const PHPACTOR_ARGS = [
  'language-server',
  `--config-extra=${JSON.stringify(PHPACTOR_CONFIG)}`
]

/** Terminal colour codes, which `--no-ansi` should already leave out. */
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

/** Asks the version alone; nothing else on the command line. */
export const PHPACTOR_VERSION_ARGS = ['--version', '--no-ansi']

/** A PATH value's absolute folders; an empty or relative entry names a folder in the current one. */
const absoluteFolders = (path: string | undefined): string[] =>
  (path ?? '').split(delimiter).filter((each) => isAbsolute(each))

/** A PATH value with only its absolute folders. */
export const absolutePath = (path: string | undefined): string =>
  absoluteFolders(path).join(delimiter)

/**
 * Phpactor's environment over the app's: it starts in a project, so its `env php` and the tools it
 * runs (find, git) look only in absolute folders; trusting every project's config is never inherited.
 */
export const phpactorEnvironment = (path: string | undefined): Record<string, string | null> => ({
  PHPACTOR_UNCONDITIONAL_TRUST: null,
  PATH: absolutePath(path)
})

/**
 * Where `executable` is in a PATH value's absolute folders, as a regular file (links followed) the
 * user may run, or null. A relative entry would name a file in the project the server starts in, and
 * a folder of that name is skipped.
 */
export async function executableOnPath(
  executable: string,
  path: string | undefined
): Promise<string | null> {
  for (const folder of absoluteFolders(path)) {
    const file = join(folder, executable)
    const regular = await stat(file).then(
      (found) => found.isFile(),
      () => false
    )
    if (!regular) continue
    const runnable = await access(file, constants.X_OK).then(
      () => true,
      () => false
    )
    if (runnable) return file
  }
  return null
}

/**
 * Why Phpactor's answer to `--version` (null when it gave none) rules it out, or null for a release
 * the app supports. Only a release number is ever quoted back, never what else it printed.
 */
export function phpactorVersionRefusal(output: string | null): string | null {
  if (output === null)
    return `Phpactor didn't report its version, so it wasn't started. Check that \`phpactor --version\` works in a terminal, ${RECHECK}`
  const lines = output.replaceAll(COLOURS, '').split(/\r?\n/)
  const line = lines.map((each) => each.trim()).find((each) => each !== '') ?? ''
  const match = /^Phpactor (\d{4})\.(\d{1,2})\.(\d{1,2})\.(\d{1,4})$/.exec(line)
  if (!match)
    return `Phpactor didn't report a release version (${MINIMUM} or newer is needed), so it wasn't started. Install a Phpactor release, ${RECHECK}`
  const release = match.slice(1).map(Number)
  const index = release.findIndex((part, at) => part !== MINIMUM_RELEASE[at])
  const older = index !== -1 && (release[index] ?? 0) < (MINIMUM_RELEASE[index] ?? 0)
  if (!older) return null
  return `Phpactor ${release.join('.')} is older than ${MINIMUM}, which loads a project's .phpactor.json without asking, so it wasn't started. Update Phpactor, ${RECHECK}`
}
