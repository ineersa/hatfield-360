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

  it('names a `venv` folder to ty as the folder, never its interpreter', async () => {
    await makeVenv('venv')
    expect(await pythonConfiguration(root)).toEqual({
      settings: { ty: { configuration: { environment: { python: join(root, 'venv') } } } }
    })
  })

  it('leaves ty to find `.venv` itself, or no environment at all', async () => {
    expect(await pythonConfiguration(root)).toEqual({})
    await makeVenv('venv')
    await makeVenv('.venv')
    expect(await pythonConfiguration(root)).toEqual({})
  })
})
