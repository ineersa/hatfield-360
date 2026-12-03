import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  adjustPython,
  expectedLibraryRoots,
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
