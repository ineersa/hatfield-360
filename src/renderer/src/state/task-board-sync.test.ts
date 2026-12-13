import { describe, expect, it } from 'vitest'
import type { TaskRepository, TaskSourceProblem } from '../../../shared/task-board-api'
import type { WorkspaceFolder, WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'
import { type BoardRepository, syncedRepositories, taskScopeKey } from './task-board-sync'

const base = {
  id: 'acme/app',
  name: 'app',
  url: 'https://github.com/acme/app',
  field: 'Workflow',
  projects: ['app'],
  pinned: false
}
const empty = { tasks: [], total: 0, dropped: 0 }
const listed = (viewer: string): TaskRepository => ({
  ...base,
  status: 'listed',
  viewer,
  otherOptions: [],
  stages: { TODO: empty, 'IN-PROGRESS': empty, 'CODE-REVIEW': empty, DONE: { ...empty, total: 3 } }
})
const failed = (problem: TaskSourceProblem, viewer: string | null): TaskRepository => ({
  ...base,
  status: 'problem',
  problem,
  message: 'gh did not answer within 30 s.',
  viewer
})
const earlier: BoardRepository[] = [{ ...listed('alice'), readAt: 1000 }]

describe('syncedRepositories', () => {
  it('takes a fresh read, with its time', () => {
    expect(syncedRepositories([listed('bob')], earlier, 2000)).toEqual([
      { ...listed('bob'), readAt: 2000 }
    ])
  })

  it('keeps the earlier tasks, marked stale and with their own time, after a passing failure of the same account', () => {
    expect(syncedRepositories([failed('unavailable', 'alice')], earlier, 2000)).toEqual([
      { ...listed('alice'), readAt: 1000, stale: 'gh did not answer within 30 s.' }
    ])
  })

  it('drops them when the account changed, couldn’t be confirmed, or the failure may be the account’s', () => {
    for (const next of [
      failed('unavailable', 'bob'),
      failed('unavailable', null),
      failed('failed', 'alice'),
      failed('signed-out', null),
      failed('account-changed', null)
    ])
      expect(syncedRepositories([next], earlier, 2000)).toEqual([{ ...next, readAt: null }])
  })
})

const folder = (path: string, extra: Partial<WorkspaceFolder> = {}): WorkspaceFolder => ({
  path,
  name: path.slice(1),
  kind: 'project',
  multiRepo: false,
  missing: false,
  excluded: [],
  ...extra
})
const workspace = (folders: WorkspaceFolder[]): WorkspaceView => ({
  name: 'Default Workspace',
  file: null,
  folders,
  terminalGeneration: 0,
  problem: null,
  notice: null,
  recent: []
})
const tree = (path: string, branch: string) => ({
  path,
  name: path.slice(1),
  branch,
  head: 'abc',
  project: true,
  locked: false,
  prunable: false
})

describe('taskScopeKey', () => {
  const app: ProjectWorktrees = { folder: '/app', status: 'git', worktrees: [tree('/app', 'main')] }

  it('waits until git has looked at every project', () => {
    expect(taskScopeKey(workspace([folder('/app'), folder('/new')]), { '/app': app })).toBe(null)
  })

  it('changes with the projects and the repositories found in them, not with a branch switch', () => {
    const key = taskScopeKey(workspace([folder('/app')]), { '/app': app })
    const switched = { ...app, worktrees: [tree('/app', 'feature')] }
    expect(taskScopeKey(workspace([folder('/app')]), { '/app': switched })).toBe(key)
    const apps: ProjectWorktrees = { folder: '/apps', status: 'not-git' }
    const marked: ProjectWorktrees = {
      ...apps,
      repositories: [{ folder: '/apps/api', status: 'git', worktrees: [tree('/apps/api', 'main')] }]
    }
    const before = taskScopeKey(workspace([folder('/apps')]), { '/apps': apps })
    expect(
      taskScopeKey(workspace([folder('/apps', { multiRepo: true })]), { '/apps': marked })
    ).not.toBe(before)
    // A folder that is no longer a project, or is gone, leaves the scope.
    expect(
      taskScopeKey(workspace([folder('/app', { kind: 'folder' }), folder('/apps')]), {
        '/apps': apps
      })
    ).toBe(before)
    expect(
      taskScopeKey(workspace([folder('/app', { missing: true }), folder('/apps')]), {
        '/apps': apps
      })
    ).toBe(before)
  })
})
