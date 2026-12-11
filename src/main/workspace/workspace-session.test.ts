import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultInstructionsFile } from './workspace-file'
import { WorkspaceStore } from './workspace-session'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'h360-ws-session-test-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('WorkspaceStore generated workspace Save As and Duplicate', () => {
  it('renames a generated workspace and moves its map file on Save As', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const project = join(dir, 'project')
      await mkdir(project)
      const store = new WorkspaceStore(
        () => userData,
        () => true
      )
      try {
        const initial = await store.view()
        expect(initial.file).not.toBeNull()
        const generatedFile = initial.file ?? ''
        const generatedMap = defaultInstructionsFile(generatedFile)
        await store.addFolder(project)
        await writeFile(generatedMap, '# Workspace map\n')

        const renamed = join(store.workspacesFolder(), 'my-project.hatfield-workspace')
        await store.saveWorkspaceAs(renamed, 'save-as')

        const after = await store.view()
        expect(after.name).toBe('my-project')
        expect(after.file).toBe(renamed)
        expect(after.folders.map((folder) => folder.path)).toEqual([project])
        expect(after.recent.map((entry) => entry.path)).not.toContain(generatedFile)

        const files = await readdir(store.workspacesFolder())
        expect(files).toContain('my-project.hatfield-workspace')
        expect(files).toContain('my-project.workspace.md')
        expect(files).not.toContain(`${initial.name}.hatfield-workspace`)
        expect(files).not.toContain(`${initial.name}.workspace.md`)
        expect(await readFile(defaultInstructionsFile(renamed), 'utf8')).toBe('# Workspace map\n')
      } finally {
        await store.shutdown()
      }
    })
  })

  it('keeps the generated workspace on Duplicate', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const project = join(dir, 'project')
      await mkdir(project)
      const store = new WorkspaceStore(
        () => userData,
        () => true
      )
      try {
        const initial = await store.view()
        const generatedFile = initial.file ?? ''
        await store.addFolder(project)

        const copy = join(store.workspacesFolder(), 'copy-work.hatfield-workspace')
        await store.saveWorkspaceAs(copy, 'duplicate')

        const after = await store.view()
        expect(after.name).toBe('copy-work')
        expect(after.recent.map((entry) => entry.path)).toContain(generatedFile)
        const files = await readdir(store.workspacesFolder())
        expect(files).toContain(`${initial.name}.hatfield-workspace`)
        expect(files).toContain('copy-work.hatfield-workspace')
      } finally {
        await store.shutdown()
      }
    })
  })

  it('keeps an empty generated workspace after explicitly saving it in place', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const store = new WorkspaceStore(
        () => userData,
        () => true
      )
      const initial = await store.view()
      const generatedFile = initial.file ?? ''
      await store.saveWorkspaceAs(generatedFile, 'save-as')
      await store.shutdown()

      const files = await readdir(store.workspacesFolder())
      expect(files).toContain(`${initial.name}.hatfield-workspace`)
    })
  })
})
