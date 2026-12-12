import { describe, expect, it } from 'vitest'
import type { WorkspaceFolder } from '../../../shared/workspace-api'
import type { ProjectWorktrees, Worktree } from '../../../shared/worktree-api'
import { chatFolderHolding, chatFolders } from './chat-folders'

const folder = (
  path: string,
  name: string,
  extra: Partial<WorkspaceFolder> = {}
): WorkspaceFolder => ({
  path,
  name,
  kind: 'project',
  multiRepo: false,
  missing: false,
  excluded: [],
  ...extra
})

const tree = (path: string, branch: string, extra: Partial<Worktree> = {}): Worktree => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  branch,
  head: 'abc1234',
  project: false,
  locked: false,
  prunable: false,
  ...extra
})

describe('chat folders', () => {
  it('lists the folders main starts a chat in: present folders and their live linked worktrees', () => {
    const projects: Record<string, ProjectWorktrees> = {
      '/w/app': {
        folder: '/w/app',
        status: 'git',
        worktrees: [
          tree('/w/app', 'main', { project: true }),
          tree('/w/app-fix', 'fix'),
          tree('/w/app-gone', 'gone', { prunable: true })
        ]
      },
      '/w/mono': {
        folder: '/w/mono',
        status: 'not-git',
        repositories: [
          {
            folder: '/w/mono/api',
            status: 'git',
            worktrees: [tree('/w/mono/api', 'main', { project: true }), tree('/w/api-wt', 'wt')]
          }
        ]
      },
      '/w/lost': { folder: '/w/lost', status: 'git', worktrees: [tree('/w/lost-wt', 'x')] }
    }
    const folders = [
      folder('/w/app', 'app'),
      folder('/w/mono', 'mono', { multiRepo: true }),
      folder('/w/lost', 'lost', { missing: true }),
      folder('/w/notes', 'notes', { kind: 'folder' })
    ]
    expect(chatFolders(folders, projects)).toEqual([
      { path: '/w/app', name: 'app' },
      { path: '/w/app-fix', name: 'app-fix (fix)' },
      { path: '/w/mono', name: 'mono' },
      { path: '/w/api-wt', name: 'api-wt (wt)' },
      { path: '/w/notes', name: 'notes' }
    ])
  })

  it('places a path in the innermost folder holding it, never in a folder its name only starts with', () => {
    const choices = [
      { path: '/w/app', name: 'app' },
      { path: '/w/app/.worktrees/fix', name: 'fix (fix)' },
      { path: '/w/app2', name: 'app2' }
    ]
    expect(chatFolderHolding('/w/app/.worktrees/fix/src/a.ts', choices)).toBe(
      '/w/app/.worktrees/fix'
    )
    expect(chatFolderHolding('/w/app/src/a.ts', choices)).toBe('/w/app')
    expect(chatFolderHolding('/w/app2/b.ts', choices)).toBe('/w/app2')
    expect(chatFolderHolding('/w/application/c.ts', choices)).toBeNull()
  })
})
