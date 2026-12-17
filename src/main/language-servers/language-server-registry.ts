import { execFile } from 'node:child_process'
import { unpackedPath } from '../asar-unpacked-path'
import { constants } from 'node:fs'
import { access, mkdir, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, parse } from 'node:path'
import { promisify } from 'node:util'
import { expectedRealPath, realRoots } from '../files/path-containment'
import { gitIgnoreRules } from '../git/ignore-rules'
import { intelephenseExclude } from './intelephense-exclude'
import { indexNeedsClearing } from './intelephense-index'
import { isPythonLibraryFolder, libraryFoldersBesideHome } from './library-folders'
import { type IntelephenseLicence, PHP_LANGUAGES } from '../../shared/language-server-settings-api'
import type { PhpServer } from '../../shared/settings-api'
import { isPlainObject } from '../../shared/plain-object'
import type { OptionPaths } from './language-server-options'
import {
  executableOnPath,
  PHPACTOR_ARGS,
  PHPACTOR_MISSING,
  PHPACTOR_VERSION_ARGS,
  phpactorEnvironment,
  phpactorVersionRefusal
} from './phpactor'
import { phpactorExclude, phpactorIndexPath } from './phpactor-index'

type JsonObject = Record<string, unknown>

/** What main tells a server when it starts for a project root. */
export type ServerConfiguration = {
  initializationOptions?: JsonObject
  /** Answers to the server's `workspace/configuration` requests, also pushed once it starts. */
  settings?: JsonObject
  /** Variables set in the server process's environment; null removes one the app inherited. */
  environment?: Record<string, string | null>
}

/** How to start a server: a script run on Electron's own Node, or an executable. */
export type ServerCommand = { file: string; args: string[]; node: boolean }

export type LanguageServerDefinition = {
  /** Shown to the user, as in "The PHP language server". */
  name: string
  languages: string[]
  /** The command, or why it isn't available and how to install it. */
  command: () => Promise<ServerCommand | { missing: string }>
  /**
   * Worked out by main for each start (its workspace folder), never taken from the page; `storage`
   * is a folder of the app's own the server may keep its index in, `excluded` the folders in
   * `root` the user excluded.
   */
  configure?: (
    root: string,
    storage: string,
    excluded: readonly string[]
  ) => Promise<ServerConfiguration>
  /**
   * Folders outside any project holding the language's own sources (standard library, stubs),
   * which Go to Definition may open read-only.
   */
  librarySources?: () => Promise<string[]>
  /** Shipped with the app, so never missing. */
  bundled?: true
  /** Options main sets that no options file may change. */
  owned?: OptionPaths
  /** Options a workspace file may not set, on top of those named as programs, paths or environment. */
  workspaceRefused?: OptionPaths
  /** The configuration once the user's options are merged in, for what main sets in answer to them. */
  adjust?: (configuration: ServerConfiguration) => ServerConfiguration
  /** Why a found command must not start, asked only as a file starts it, never to show Settings. */
  startRefusal?: (command: ServerCommand) => Promise<string | null>
}

const fixed = (configuration: ServerConfiguration) => (): Promise<ServerConfiguration> =>
  Promise.resolve(configuration)

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/** A tool that hangs or waits on the network (a toolchain download) gives up and counts as missing. */
const TOOL_TIMEOUT_MS = 10_000

/**
 * Runs one of the user's tools from the file system's root, never from a folder holding a project
 * (Python would import modules from it), and stops it if it hangs.
 */
const runTool = (file: string, args: string[], env?: NodeJS.ProcessEnv) =>
  promisify(execFile)(file, args, {
    cwd: parse(process.execPath).root,
    timeout: TOOL_TIMEOUT_MS,
    ...(env && { env })
  })

type UserPython = { executable: string; path: string[] }

let userPythonFound: Promise<UserPython | null> | undefined

/** The user's own interpreter (`python3` on PATH) and where it finds modules, asked once per run. */
function userPython(): Promise<UserPython | null> {
  userPythonFound ??= findUserPython()
  return userPythonFound
}

async function findUserPython(): Promise<UserPython | null> {
  for (const python of ['python3', 'python']) {
    try {
      const { stdout } = await runTool(python, [
        '-c',
        'import json, sys; print(json.dumps([sys.executable, sys.path]))'
      ])
      const found: unknown = JSON.parse(stdout)
      const executable: unknown = Array.isArray(found) ? found.at(0) : undefined
      const paths: unknown = Array.isArray(found) ? found.at(1) : undefined
      if (typeof executable !== 'string' || !isAbsolute(executable) || !Array.isArray(paths))
        return null
      const path = paths.filter(
        (each): each is string => typeof each === 'string' && isAbsolute(each)
      )
      return { executable, path }
    } catch {
      // Not installed under this name; the next one may be.
    }
  }
  return null
}

/** The licence key files main looks for, in order, and the first that exists. */
export async function intelephenseLicence(): Promise<Omit<IntelephenseLicence, 'fromSettings'>> {
  const folder = join(homedir(), 'intelephense')
  const searched = ['licence.txt', 'license.txt'].map((name) => join(folder, name))
  for (const file of searched) if (await exists(file)) return { searched, found: file }
  return { searched, found: null }
}

/**
 * Intelephense finds a key in its global storage folder; a key in `~/intelephense` (`licence.txt` or
 * `license.txt`) is passed as a path, which it reads itself. Its index is the app's own: the default
 * one is shared with every other Intelephense (an editor, another build) indexing without these
 * exclusions, and Intelephense keeps what an index already holds.
 */
async function intelephenseConfiguration(
  root: string,
  storage: string,
  excluded: readonly string[]
): Promise<ServerConfiguration> {
  const licenceKey = (await intelephenseLicence()).found ?? undefined
  const storagePath = join(storage, 'intelephense')
  const exclude = intelephenseExclude(root, await gitIgnoreRules(root), excluded)
  const clearCache = await indexNeedsClearing(storagePath, root, exclude)
  return {
    initializationOptions: {
      storagePath,
      ...(clearCache ? { clearCache } : {}),
      ...(licenceKey === undefined ? {} : { licenceKey })
    },
    settings: {
      intelephense: { telemetry: { enabled: false }, files: { exclude } }
    }
  }
}

/**
 * A script run on the app's own Node; `resolve` finds it lazily, as a literal path tools can follow.
 * Packaged, a script unpacked from the asar runs from there.
 */
const nodeScript =
  (resolve: () => string, ...args: string[]) =>
  async (): Promise<ServerCommand> => {
    const file = resolve()
    const real = unpackedPath(file)
    return { file: real !== file && (await exists(real)) ? real : file, args, node: true }
  }

/** A folder inside a bundled package, as the server running from the unpacked copy names it too. */
const packageFolder =
  (resolve: () => string, ...path: string[]) =>
  async (): Promise<string[]> => {
    const folder = join(dirname(resolve()), ...path)
    return [...new Set([folder, unpackedPath(folder)])]
  }

/** The native TypeScript build's `lib` folder: its server and the standard library's `.d.ts` files. */
function typescriptLib(): string {
  const name = `@typescript/typescript-${process.platform}-${process.arch}`
  const fromTypescript = createRequire(require.resolve('typescript/package.json'))
  return unpackedPath(join(dirname(fromTypescript.resolve(`${name}/package.json`)), 'lib'))
}

/** TypeScript 7 is native and has its own language server (`tsc --lsp`). */
async function typescriptCommand(): Promise<ServerCommand | { missing: string }> {
  try {
    const file = join(typescriptLib(), process.platform === 'win32' ? 'tsc.exe' : 'tsc')
    return { file, args: ['--lsp', '--stdio'], node: false }
  } catch {
    return {
      missing: `TypeScript has no language server build for ${process.platform}-${process.arch}.`
    }
  }
}

/** An executable the user installs themselves, found on PATH. */
const onPath =
  (executable: string, args: string[], install: string) =>
  async (): Promise<ServerCommand | { missing: string }> => {
    const names =
      process.platform === 'win32' ? [`${executable}.exe`, `${executable}.cmd`] : [executable]
    for (const folder of (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
      for (const name of names) {
        const file = join(folder, name)
        const found = await access(file, constants.X_OK).then(
          () => true,
          () => false
        )
        if (found) return { file, args, node: false }
      }
    }
    return { missing: `${executable} isn't installed. ${install}` }
  }

/**
 * Where Python finds modules (its standard library, site-packages, `PYTHONPATH`), as the user's
 * `python3` reports it: ty resolves imports there when typeshed has no stub. In home,
 * only Python's own folders count.
 */
async function pythonSources(): Promise<string[]> {
  const python = await userPython()
  if (!python) return []
  const [home = homedir()] = await realRoots([homedir()])
  const folders = await realRoots(python.path)
  return folders.filter((folder) => isPythonLibraryFolder(folder, home))
}

const tyCommand = onPath('ty', ['server'], 'Install it with `uv tool install ty`.')

/**
 * Where ty writes out the typeshed stubs built into it, for Go to Definition to open. Made here if
 * missing, as library folders are found once per run and ty writes it only on its first lookup;
 * nothing is made without ty.
 */
async function tyTypeshed(): Promise<string[]> {
  if ('missing' in (await tyCommand())) return []
  // XDG says a relative path is ignored, as ty does.
  const xdg = process.env['XDG_CACHE_HOME']
  const cache = xdg !== undefined && isAbsolute(xdg) ? xdg : join(homedir(), '.cache')
  const folder = join(cache, 'ty', 'vendored', 'typeshed')
  return mkdir(folder, { recursive: true }).then(
    () => [folder],
    () => []
  )
}

/**
 * ty finds a project's `.venv` itself, but not a `venv` folder, so it is named for it in
 * `VIRTUAL_ENV`, which an environment the project's ty config chooses still overrides. ty reads the
 * folder; its interpreter, the repository's own file, is never run. An environment active in the
 * shell the app was started from belongs to some other project, so ty never inherits it (without a
 * project environment it still finds that shell's `python` on PATH).
 */
export async function pythonConfiguration(root: string): Promise<ServerConfiguration> {
  const venv = join(root, 'venv')
  const [dotVenv, plainVenv] = await Promise.all([
    exists(join(root, '.venv')),
    exists(join(venv, 'pyvenv.cfg'))
  ])
  return {
    environment: { VIRTUAL_ENV: !dotVenv && plainVenv ? venv : null, CONDA_PREFIX: null }
  }
}

/**
 * ty's options that choose an environment (`configuration.environment.python`) or a config file
 * that may: either is the user's choice, so the `venv` hint is dropped.
 */
export function adjustPython(configuration: ServerConfiguration): ServerConfiguration {
  const chooses = [configuration.settings?.['ty'], configuration.initializationOptions].some(
    (options) => {
      if (!isPlainObject(options)) return false
      const inline = options['configuration']
      const environment = isPlainObject(inline) ? inline['environment'] : undefined
      return (
        options['configurationFile'] !== undefined ||
        (isPlainObject(environment) && environment['python'] !== undefined)
      )
    }
  )
  if (!chooses) return configuration
  return { ...configuration, environment: { ...configuration.environment, VIRTUAL_ENV: null } }
}

/** Go's standard library and module cache, as the user's `go` reports them; none without Go. */
async function goSources(): Promise<string[]> {
  try {
    // The installed toolchain answers; `go` never downloads another to do it.
    const { stdout } = await runTool('go', ['env', 'GOROOT', 'GOMODCACHE'], {
      ...process.env,
      GOTOOLCHAIN: 'local'
    })
    return stdout.split(/\r?\n/).filter(Boolean)
  } catch {
    return []
  }
}

const RUST_ANALYZER_INSTALL = 'Install it with `rustup component add rust-analyzer`.'

let defaultToolchainFound: Promise<string | null> | undefined

/**
 * rustup's default toolchain, asked from the file-system root so no project's `rust-toolchain.toml`
 * answers; null without rustup. Asked once per run.
 */
function defaultToolchain(): Promise<string | null> {
  defaultToolchainFound ??= runTool('rustup', ['show', 'active-toolchain'], {
    ...process.env,
    RUSTUP_AUTO_INSTALL: '0'
  }).then(
    ({ stdout }) => /^\S+/.exec(stdout.trim())?.[0] ?? null,
    () => null
  )
  return defaultToolchainFound
}

/**
 * Every rustup proxy (rust-analyzer, cargo, rustc) held to the default toolchain: a project's
 * `rust-toolchain.toml` may name a toolchain inside the repository, whose binaries would then run.
 */
async function rustupEnvironment(): Promise<Record<string, string>> {
  const toolchain = await defaultToolchain()
  return toolchain === null ? {} : { RUSTUP_TOOLCHAIN: toolchain, RUSTUP_AUTO_INSTALL: '0' }
}

const rustAnalyzerOnPath = onPath('rust-analyzer', [], RUST_ANALYZER_INSTALL)

/**
 * The default toolchain's own rust-analyzer, never rustup's proxy, which would pick a toolchain by
 * the project folder it starts in; without rustup, one on PATH. Either must run: the proxy is on
 * PATH whether or not its component is installed.
 */
async function rustAnalyzerCommand(): Promise<ServerCommand | { missing: string }> {
  const missing = { missing: `rust-analyzer isn't installed. ${RUST_ANALYZER_INSTALL}` }
  const env = { ...process.env, ...(await rustupEnvironment()) }
  let command: ServerCommand
  if ((await defaultToolchain()) !== null) {
    try {
      const { stdout } = await runTool('rustup', ['which', 'rust-analyzer'], env)
      const file = stdout.trim()
      if (!isAbsolute(file)) return missing
      command = { file, args: [], node: false }
    } catch {
      return missing
    }
  } else {
    const found = await rustAnalyzerOnPath()
    if ('missing' in found) return found
    command = found
  }
  try {
    await runTool(command.file, ['--version'], env)
    return command
  } catch {
    return missing
  }
}

/**
 * Off: each runs the project's own code (build scripts, proc macros, and `cargo check` runs both).
 * Without them, every derive and `env!("OUT_DIR")` would be flagged.
 */
const RUST_ANALYZER_SETTINGS = {
  cargo: { buildScripts: { enable: false } },
  procMacro: { enable: false },
  checkOnSave: false,
  diagnostics: { disabled: ['unresolved-proc-macro', 'unresolved-env-var'] }
}

/**
 * The options that make rust-analyzer run the project's code or read projects elsewhere, from either
 * block, with the old names it still turns into them (its `patch_old_style.rs`).
 */
const RUST_RUNS_CODE = [
  ['cargo', 'buildScripts'],
  ['cargo', 'runBuildScripts'],
  ['cargo', 'loadOutDirsFromCheck'],
  ['cargo', 'useRustcWrapperForBuildScripts'],
  ['procMacro'],
  ['experimental', 'procAttrMacros'],
  ['checkOnSave'],
  ['check'],
  ['runnables'],
  // Cargo manifests or project files anywhere on disk, each with its own sysroot and build.
  ['linkedProjects'],
  ['workspace', 'discoverConfig'],
  ['rustc'],
  ['rustcSource'],
  ['vfs', 'extraIncludes']
]

/** The options that let ty run uv, which installs (and so may build) what a script or project declares. */
const TY_RUNS_UV = [['experimental'], ['untrustedWorkspace'], ['configuration', 'project-manager']]

async function rustConfiguration(): Promise<ServerConfiguration> {
  return {
    initializationOptions: RUST_ANALYZER_SETTINGS,
    settings: { 'rust-analyzer': RUST_ANALYZER_SETTINGS },
    environment: await rustupEnvironment()
  }
}

/**
 * The default toolchain's standard library sources (`rust-src`), the one the server analyses with,
 * and the crates Cargo downloaded; none without Rust.
 */
async function rustSources(): Promise<string[]> {
  const cargoHome = process.env['CARGO_HOME']
  const cargo =
    cargoHome !== undefined && isAbsolute(cargoHome) ? cargoHome : join(homedir(), '.cargo')
  const crates = [join(cargo, 'registry', 'src'), join(cargo, 'git', 'checkouts')]
  try {
    const { stdout } = await runTool('rustc', ['--print', 'sysroot'], {
      ...process.env,
      ...(await rustupEnvironment())
    })
    const sysroot = stdout.trim()
    if (!isAbsolute(sysroot)) return crates
    return [join(sysroot, 'lib', 'rustlib', 'src', 'rust', 'library'), ...crates]
  } catch {
    return crates
  }
}

const LANGUAGE_SERVERS: LanguageServerDefinition[] = [
  {
    name: 'TypeScript',
    languages: ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'],
    command: typescriptCommand,
    librarySources: async () => [typescriptLib()],
    bundled: true
  },
  {
    name: 'JSON',
    languages: ['json', 'jsonc'],
    command: nodeScript(
      () =>
        require.resolve('vscode-langservers-extracted/lib/json-language-server/node/jsonServerMain.js'),
      '--stdio'
    ),
    bundled: true,
    // Schemas on other protocols are asked of main, which never downloads them.
    owned: { initializationOptions: [['handledSchemaProtocols']] },
    configure: fixed({
      initializationOptions: { provideFormatter: true, handledSchemaProtocols: ['file'] },
      settings: { json: { validate: { enable: true }, format: { enable: true } } }
    })
  },
  {
    name: 'CSS',
    languages: ['css', 'scss', 'less'],
    command: nodeScript(
      () =>
        require.resolve('vscode-langservers-extracted/lib/css-language-server/node/cssServerMain.js'),
      '--stdio'
    ),
    bundled: true,
    configure: fixed({
      settings: { css: { validate: true }, scss: { validate: true }, less: { validate: true } }
    })
  },
  {
    name: 'HTML',
    languages: ['html'],
    command: nodeScript(
      () =>
        require.resolve('vscode-langservers-extracted/lib/html-language-server/node/htmlServerMain.js'),
      '--stdio'
    ),
    bundled: true,
    configure: fixed({
      initializationOptions: {
        provideFormatter: true,
        embeddedLanguages: { css: true, javascript: true }
      }
    })
  },
  {
    name: 'Python',
    languages: ['python'],
    // ty finds the project's virtualenv and the interpreter on PATH by their files, never running one.
    command: tyCommand,
    librarySources: async () => [...(await tyTypeshed()), ...(await pythonSources())],
    configure: (root) => pythonConfiguration(root),
    adjust: adjustPython,
    workspaceRefused: {
      initializationOptions: TY_RUNS_UV,
      settings: TY_RUNS_UV.map((path) => ['ty', ...path])
    }
  },
  {
    name: 'PHP',
    languages: PHP_LANGUAGES,
    command: nodeScript(() => require.resolve('intelephense/lib/intelephense.js'), '--stdio'),
    librarySources: packageFolder(
      () => require.resolve('intelephense/lib/intelephense.js'),
      'stub'
    ),
    bundled: true,
    // The index is the app's own, and cleared only when main finds it out of date against these
    // exclusions (gitignore and the user's excluded folders); telemetry stays off.
    owned: {
      initializationOptions: [['storagePath'], ['clearCache']],
      settings: [
        ['intelephense', 'files', 'exclude'],
        ['intelephense', 'telemetry']
      ]
    },
    configure: intelephenseConfiguration
  },
  {
    name: 'Go',
    languages: ['go'],
    command: onPath(
      'gopls',
      ['serve'],
      'Install it with `go install golang.org/x/tools/gopls@latest`.'
    ),
    librarySources: goSources
  },
  {
    name: 'Rust',
    languages: ['rust'],
    command: rustAnalyzerCommand,
    librarySources: rustSources,
    workspaceRefused: {
      initializationOptions: RUST_RUNS_CODE,
      settings: RUST_RUNS_CODE.map((path) => ['rust-analyzer', ...path])
    },
    configure: rustConfiguration
  }
]

/** Phpactor's executables already found to be a supported release, by what they were on disk. */
const supportedPhpactor = new Map<string, string>()

/**
 * Asks the found Phpactor its version as it is about to start, from the file system's root (no
 * project's config or tools) and with its own environment; a release older than the trusted-config
 * one, or no release at all, isn't started. Settings never asks.
 */
async function phpactorRefusal(command: ServerCommand): Promise<string | null> {
  const identity = await stat(command.file).then(
    (found) => `${found.dev}:${found.ino}:${found.size}:${found.mtimeMs}`,
    () => null
  )
  if (identity !== null && supportedPhpactor.get(command.file) === identity) return null
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const [name, value] of Object.entries(phpactorEnvironment(process.env['PATH']))) {
    if (value === null) delete env[name]
    else env[name] = value
  }
  const output = await runTool(command.file, PHPACTOR_VERSION_ARGS, env).then(
    ({ stdout }) => stdout,
    () => null
  )
  const refusal = phpactorVersionRefusal(output)
  if (refusal === null && identity !== null) supportedPhpactor.set(command.file, identity)
  return refusal
}

/**
 * Phpactor indexes what git ignores and what the user excluded only when told, in an index of the
 * app's own for that root and those exclusions (it never drops what an index holds). Both go in
 * `initialize`, which Phpactor applies over every other configuration, not on its command line.
 */
async function phpactorConfiguration(
  root: string,
  storage: string,
  excluded: readonly string[]
): Promise<ServerConfiguration> {
  const real = await realpath(root).catch(() => root)
  const exclude = phpactorExclude(root, real, await gitIgnoreRules(root), excluded)
  const indexPath = phpactorIndexPath(storage, root, exclude)
  await mkdir(indexPath, { recursive: true })
  return {
    initializationOptions: {
      'indexer.exclude_patterns': exclude,
      'indexer.index_path': indexPath
    },
    environment: phpactorEnvironment(process.env['PATH'])
  }
}

/**
 * The user's own Phpactor, chosen in Settings instead of Intelephense. It takes none of PHP's
 * options from language-servers.json (Intelephense's, licence included), as it isn't named there.
 */
export const PHPACTOR: LanguageServerDefinition = {
  name: 'Phpactor',
  languages: PHP_LANGUAGES,
  command: async () => {
    const file = await executableOnPath('phpactor', process.env['PATH'])
    return file === null
      ? { missing: PHPACTOR_MISSING }
      : { file, args: PHPACTOR_ARGS, node: false }
  },
  startRefusal: phpactorRefusal,
  configure: phpactorConfiguration
}

const sources = new WeakMap<LanguageServerDefinition, Promise<string[]>>()

/** The folders a server names for its library sources, existing or not; asked once per run. */
function librarySources(definition: LanguageServerDefinition): Promise<string[]> {
  let found = sources.get(definition)
  if (!found) {
    found = (definition.librarySources?.() ?? Promise.resolve([])).catch(() => [])
    sources.set(definition, found)
  }
  return found
}

let realHomeFound: Promise<string> | undefined
const realHome = (): Promise<string> => {
  realHomeFound ??= realRoots([homedir()]).then(([home = homedir()]) => home)
  return realHomeFound
}

const foundFolders = new Map<string, string>()

/**
 * Where a library folder really is, kept once it exists. One missing at first is looked for again
 * each time: a server or Cargo makes some only once a project needs them (`rust-src`, git crates).
 */
async function realFolder(folder: string): Promise<string | null> {
  const known = foundFolders.get(folder)
  if (known !== undefined) return known
  const [real] = await realRoots([folder])
  if (real !== undefined) foundFolders.set(folder, real)
  return real ?? null
}

/** The server's library folders that exist, as real paths, none home or above it. */
export async function libraryRoots(definition: LanguageServerDefinition): Promise<string[]> {
  const folders = await Promise.all((await librarySources(definition)).map(realFolder))
  return libraryFoldersBesideHome(
    folders.filter((folder) => folder !== null),
    await realHome()
  )
}

/**
 * The server's library folders as they will be once made: the ones missing now named through
 * their real parent. Only to match a client's documents; every read checks `libraryRoots`.
 */
export async function expectedLibraryRoots(
  definition: LanguageServerDefinition
): Promise<string[]> {
  const folders = await Promise.all((await librarySources(definition)).map(expectedRealPath))
  return libraryFoldersBesideHome(folders, await realHome())
}

/** Every server's library folders: the places outside the workspace the editor may read. */
export const allLibraryRoots = async (): Promise<string[]> =>
  (await Promise.all(LANGUAGE_SERVERS.map(libraryRoots))).flat()

export const languageServers = (): readonly LanguageServerDefinition[] => LANGUAGE_SERVERS

/** Every server that may serve PHP's files, the one Settings choose or not. */
export const phpServerNames = (): string[] =>
  [...LANGUAGE_SERVERS, PHPACTOR]
    .filter((server) => server.languages.some((language) => PHP_LANGUAGES.includes(language)))
    .map((server) => server.name)

/** The server for a language; PHP's is the one Settings choose. */
export const serverForLanguage = (
  languageId: string,
  php: PhpServer = 'intelephense'
): LanguageServerDefinition | undefined =>
  php === 'phpactor' && PHPACTOR.languages.includes(languageId)
    ? PHPACTOR
    : LANGUAGE_SERVERS.find((server) => server.languages.includes(languageId))
