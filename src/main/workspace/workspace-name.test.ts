import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGeneratedWorkspaceFile } from './workspace-name'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'h360-ws-name-test-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('createGeneratedWorkspaceFile', () => {
  it('creates an empty workspace file with an adjective-animal name', async () => {
    await withTempDir(async (dir) => {
      const created = await createGeneratedWorkspaceFile(dir)
      expect(created.name).toMatch(/^[a-z]+-[a-z]+$/)
      expect(created.file).toBe(join(dir, `${created.name}.hatfield-workspace`))
      expect(JSON.parse(await readFile(created.file, 'utf8'))).toEqual({ version: 1, folders: [] })
    })
  })

  it('avoids collisions and never overwrites an existing workspace file', async () => {
    await withTempDir(async (dir) => {
      const existing = join(dir, 'calm-otter.hatfield-workspace')
      const original = '{"version":1,"folders":[{"path":"/keep"}]}\n'
      await writeFile(existing, original)

      const created = await createGeneratedWorkspaceFile(dir, {
        adjectives: ['calm'],
        animals: ['otter', 'heron']
      })

      expect(created.name).toBe('calm-heron')
      expect(await readFile(existing, 'utf8')).toBe(original)
    })
  })

  it('adds a numeric suffix when every adjective-animal pair already exists', async () => {
    await withTempDir(async (dir) => {
      await writeFile(join(dir, 'calm-otter.hatfield-workspace'), '{"version":1,"folders":[]}\n')
      await writeFile(join(dir, 'calm-otter-2.hatfield-workspace'), '{"version":1,"folders":[]}\n')

      const created = await createGeneratedWorkspaceFile(dir, {
        adjectives: ['calm'],
        animals: ['otter']
      })

      expect(created.name).toBe('calm-otter-3')
      expect(created.file).toBe(join(dir, 'calm-otter-3.hatfield-workspace'))
    })
  })

  it('creates distinct files under concurrent calls', async () => {
    await withTempDir(async (dir) => {
      const results = await Promise.all([
        createGeneratedWorkspaceFile(dir, { adjectives: ['calm'], animals: ['otter', 'heron'] }),
        createGeneratedWorkspaceFile(dir, { adjectives: ['calm'], animals: ['otter', 'heron'] }),
        createGeneratedWorkspaceFile(dir, { adjectives: ['calm'], animals: ['otter', 'heron'] })
      ])
      expect(new Set(results.map((entry) => entry.name)).size).toBe(3)
    })
  })
})
