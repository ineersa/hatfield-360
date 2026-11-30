import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pythonConfiguration } from './language-server-registry'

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
