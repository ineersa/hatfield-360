import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  absolutePath,
  adjustPython,
  executableOnPath,
  expectedLibraryRoots,
  languageServers,
  type LanguageServerDefinition,
  libraryRoots,
  pythonConfiguration,
  serverForLanguage
} from './language-server-registry'

describe('pythonConfiguration', () => {
  let root: string

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-python-root-')))
  })

  afterEach(() => rm(root, { recursive: true, force: true }))

  const makeVenv = async (name: string) => {
    await mkdir(join(root, name, 'bin'), { recursive: true })
    await writeFile(join(root, name, 'pyvenv.cfg'), 'home = /usr/bin\n')
  }

  it("names a `venv` folder to ty as the folder, never its interpreter, below the project's own config", async () => {
    await makeVenv('venv')
    // VIRTUAL_ENV, not ty's editor settings, which would override an environment its config chooses.
    expect(await pythonConfiguration(root)).toEqual({
      environment: { VIRTUAL_ENV: join(root, 'venv'), CONDA_PREFIX: null }
    })
  })

  it("leaves ty to find `.venv` itself, or no environment at all, never the app's own", async () => {
    const inherited = { environment: { VIRTUAL_ENV: null, CONDA_PREFIX: null } }
    expect(await pythonConfiguration(root)).toEqual(inherited)
    await makeVenv('venv')
    await makeVenv('.venv')
    expect(await pythonConfiguration(root)).toEqual(inherited)
  })
})

describe('adjustPython', () => {
  const hinted = { environment: { VIRTUAL_ENV: '/project/venv', CONDA_PREFIX: null } }

  it("keeps the project's venv hint until the user's ty options choose an environment or a config file", () => {
    expect(
      adjustPython({ ...hinted, settings: { ty: { configuration: { rules: { x: 'warn' } } } } })
    ).toMatchObject(hinted)
    const dropped = { environment: { VIRTUAL_ENV: null, CONDA_PREFIX: null } }
    expect(
      adjustPython({
        ...hinted,
        settings: { ty: { configuration: { environment: { python: '/elsewhere' } } } }
      })
    ).toMatchObject(dropped)
    expect(
      adjustPython({ ...hinted, initializationOptions: { configurationFile: 'ty.ci.toml' } })
    ).toMatchObject(dropped)
  })
})

describe('Rust', () => {
  it("never runs the project's code: build scripts, proc macros and check on save are off", async () => {
    const configuration = await serverForLanguage('rust')?.configure?.('/project', '/storage', [])
    const off = {
      cargo: { buildScripts: { enable: false } },
      procMacro: { enable: false },
      checkOnSave: false
    }
    // rust-analyzer reads both: its initialization options, then `workspace/configuration`.
    expect(configuration?.initializationOptions).toMatchObject(off)
    expect(configuration?.settings).toMatchObject({ 'rust-analyzer': off })
  })
})

/** A server naming `folders` as its library sources. */
const server = (...folders: string[]): LanguageServerDefinition => ({
  name: 'Library',
  languages: [],
  command: () => Promise.resolve({ missing: '' }),
  librarySources: () => Promise.resolve(folders)
})

describe('libraryRoots', () => {
  let dir: string

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-library-')))
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('takes in a library folder made after the server first named it, as a server or Cargo makes them', async () => {
    const checkouts = join(dir, 'cargo', 'git', 'checkouts')
    const definition = server(checkouts)
    expect(await libraryRoots(definition)).toEqual([])
    // The client is told of it from the start, so files opened from it later reach the server.
    expect(await expectedLibraryRoots(definition)).toEqual([checkouts])
    await mkdir(checkouts, { recursive: true })
    expect(await libraryRoots(definition)).toEqual([checkouts])
  })

  it('never takes in a folder that appears as a link to home', async () => {
    const sources = join(dir, 'rust-src')
    const definition = server(sources)
    expect(await libraryRoots(definition)).toEqual([])
    await symlink(homedir(), sources)
    expect(await libraryRoots(definition)).toEqual([])
    expect(await expectedLibraryRoots(definition)).toEqual([])
  })
})

describe('executableOnPath', () => {
  // This test's own interpreter: a real executable, named by its folder both ways.
  const name = basename(process.execPath)
  const folder = dirname(process.execPath)

  it('finds an executable only through an absolute PATH entry, never one relative to a folder', async () => {
    const fromHere = relative(process.cwd(), folder) || '.'
    expect(await executableOnPath(name, fromHere)).toBeNull()
    expect(await executableOnPath(name, ['', fromHere, folder].join(delimiter))).toBe(
      join(folder, name)
    )
    expect(await executableOnPath(name, undefined)).toBeNull()
  })
})

describe('PHP', () => {
  it('runs Intelephense unless Settings choose Phpactor, and the choice changes no other language', () => {
    expect(serverForLanguage('php')?.name).toBe('PHP')
    expect(serverForLanguage('php', 'intelephense')?.name).toBe('PHP')
    expect(serverForLanguage('php', 'phpactor')?.name).toBe('Phpactor')
    expect(serverForLanguage('go', 'phpactor')?.name).toBe('Go')
  })

  it("gives Phpactor none of Intelephense's options, licence or index, and never trusts a project's config", async () => {
    const phpactor = serverForLanguage('php', 'phpactor')
    // Not listed, so language-servers.json and a workspace file can't name it: PHP's options stay Intelephense's.
    expect(languageServers().map((each) => each.name)).not.toContain('Phpactor')
    expect(phpactor?.owned).toBeUndefined()
    expect(phpactor?.librarySources).toBeUndefined()
    expect(await phpactor?.configure?.('/project', '/storage', [])).toEqual({
      environment: {
        PHPACTOR_UNCONDITIONAL_TRUST: null,
        PATH: absolutePath(process.env['PATH'])
      }
    })
  })

  it('starts Phpactor with a PATH of absolute folders only, so nothing it runs is looked up in the project', () => {
    const path = ['bin', '', '/usr/local/bin', '.', '/usr/bin', 'vendor/bin'].join(delimiter)
    expect(absolutePath(path)).toBe(['/usr/local/bin', '/usr/bin'].join(delimiter))
    expect(absolutePath(undefined)).toBe('')
  })
})
