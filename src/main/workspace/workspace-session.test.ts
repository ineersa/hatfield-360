import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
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

  it('does not delete a generated workspace when Save As targets the same file through a symlink', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const project = join(dir, 'project')
      const symlinkDir = join(dir, 'workspaces-link')
      await mkdir(project)
      const store = new WorkspaceStore(
        () => userData,
        () => true
      )
      try {
        const initial = await store.view()
        await store.addFolder(project)
        await symlink(store.workspacesFolder(), symlinkDir)

        const viaSymlink = join(symlinkDir, `${initial.name}.hatfield-workspace`)
        await store.saveWorkspaceAs(viaSymlink, 'save-as')

        const files = await readdir(store.workspacesFolder())
        expect(files).toContain(`${initial.name}.hatfield-workspace`)
        expect(JSON.parse(await readFile(viaSymlink, 'utf8'))).toEqual({
          version: 1,
          folders: [{ path: project, kind: 'folder' }]
        })
        await expect(
          store.saveWorkspaceAs(join(symlinkDir, 'default.hatfield-workspace'), 'save-as')
        ).rejects.toThrow('Choose another place for the workspace.')
      } finally {
        await store.shutdown()
      }
    })
  })
})

describe('WorkspaceStore default workspace lock across all open paths', () => {
  it('recognizes default.hatfield-workspace when opened via file picker, symlink, or state.current', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const symlinkDir = join(dir, 'workspaces-link')
      const first = new WorkspaceStore(() => userData)
      const second = new WorkspaceStore(
        () => userData,
        () => true
      )
      const defaultFile = join(userData, 'workspaces', 'default.hatfield-workspace')
      try {
        const firstView = await first.view()
        expect(firstView.name).toBe('Default Workspace')
        expect(firstView.file).toBeNull()
        await symlink(first.workspacesFolder(), symlinkDir)

        // Opening the default workspace file on the holding store keeps it as Default Workspace and retains the lock.
        await first.openWorkspaceFile(defaultFile)
        await first.openWorkspaceFile(join(symlinkDir, 'default.hatfield-workspace'))
        expect((await first.view()).file).toBeNull()

        // Another instance cannot bypass the lock via openWorkspaceFile (direct or symlinked).
        await second.view()
        await expect(second.openWorkspaceFile(defaultFile)).rejects.toThrow(
          'Default Workspace is already open in another Hatfield 360 window.'
        )
        await expect(
          second.openWorkspaceFile(join(symlinkDir, 'default.hatfield-workspace'))
        ).rejects.toThrow('Default Workspace is already open in another Hatfield 360 window.')

        // A store starting with state.current pointing at default.hatfield-workspace still obeys the lock.
        await writeFile(
          join(userData, 'state.json'),
          JSON.stringify({ version: 1, current: defaultFile, recent: [] })
        )
        const third = new WorkspaceStore(() => userData)
        try {
          const thirdView = await third.view()
          expect(thirdView.name).toMatch(/^[a-z]+-[a-z]+$/)
          expect(thirdView.file).not.toBeNull()
        } finally {
          await third.shutdown()
        }
      } finally {
        await second.shutdown()
        await first.shutdown()
      }

      // Once the holder shuts down, a store with state.current pointing at default.hatfield-workspace acquires it as Default Workspace.
      const fourth = new WorkspaceStore(() => userData)
      try {
        const fourthView = await fourth.view()
        expect(fourthView.name).toBe('Default Workspace')
        expect(fourthView.file).toBeNull()
      } finally {
        await fourth.shutdown()
      }
    })
  })
})

describe('WorkspaceStore named workspace lock', () => {
  it('keeps a named workspace to the one window that has it open, until it lets go', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const team = join(dir, 'team.hatfield-workspace')
      const linked = join(dir, 'linked.hatfield-workspace')
      const first = new WorkspaceStore(
        () => userData,
        () => true
      )
      const second = new WorkspaceStore(
        () => userData,
        () => true
      )
      try {
        await first.view()
        await first.saveWorkspaceAs(team)
        // Saving over the workspace it holds itself is still allowed.
        await first.saveWorkspaceAs(team)
        await symlink(team, linked)
        await second.view()
        await expect(second.openWorkspaceFile(team)).rejects.toThrow(
          'team is already open in another Hatfield 360 window.'
        )
        await expect(second.openWorkspaceFile(linked)).rejects.toThrow(
          'linked is already open in another Hatfield 360 window.'
        )
        await expect(second.saveWorkspaceAs(team)).rejects.toThrow(
          'team is already open in another Hatfield 360 window.'
        )
        expect((await readdir(dir)).toSorted()).toEqual([
          'linked.hatfield-workspace',
          'team.hatfield-workspace',
          'user-data'
        ])

        // A window reopening the last workspace while another has it opens a new one instead.
        const third = new WorkspaceStore(() => userData)
        try {
          const view = await third.view()
          expect(view.file).not.toBe(team)
          expect(view.notice?.message).toBe(
            'team is open in another Hatfield 360 window, so a new workspace was opened instead.'
          )
        } finally {
          await third.shutdown()
        }
      } finally {
        await second.shutdown()
        await first.shutdown()
      }

      const fourth = new WorkspaceStore(() => userData)
      try {
        expect((await fourth.view()).file).toBe(team)
      } finally {
        await fourth.shutdown()
      }
    })
  })

  it('keeps a workspace opened through a symlink locked, and the symlink one, after a save', async () => {
    await withTempDir(async (dir) => {
      const userData = join(dir, 'user-data')
      const team = join(dir, 'team.hatfield-workspace')
      const linked = join(dir, 'linked.hatfield-workspace')
      const project = join(dir, 'project')
      await mkdir(project)
      const first = new WorkspaceStore(
        () => userData,
        () => true
      )
      const second = new WorkspaceStore(
        () => userData,
        () => true
      )
      try {
        await first.view()
        await first.saveWorkspaceAs(team)
        await symlink(team, linked)
        await first.openWorkspaceFile(linked)
        expect(await first.addFolder(project)).toBe(true)
        expect((await lstat(linked)).isSymbolicLink()).toBe(true)
        expect(await readFile(team, 'utf8')).toContain('project')
        await second.view()
        await expect(second.openWorkspaceFile(linked)).rejects.toThrow(
          'linked is already open in another Hatfield 360 window.'
        )
      } finally {
        await second.shutdown()
        await first.shutdown()
      }
    })
  })
})
