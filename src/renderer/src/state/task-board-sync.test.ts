import { describe, expect, it } from 'vitest'
import type { Task, TaskRepository, TaskSourceProblem } from '../../../shared/task-board-api'
import type { WorkspaceFolder, WorkspaceView } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'
import {
  type BoardRepository,
  type DetailsState,
  detailsIdentity,
  followingRead,
  keptDetails,
  syncedRepositories,
  taskScopeKey
} from './task-board-sync'

const base = {
  id: 'acme/app',
  name: 'app',
  url: 'https://github.com/acme/app',
  field: 'Workflow',
  projects: ['app'],
  pinned: false
}
const empty = { read: true, tasks: [], total: 0, dropped: 0 }
const listed = (viewer: string, listedAt = '1970-01-01T00:00:02.000Z'): TaskRepository => ({
  ...base,
  status: 'listed',
  viewer,
  listedAt,
  expired: false,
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
  it('takes a read with the time its lists were read from GitHub, not the time it answered', () => {
    expect(syncedRepositories([listed('bob')], earlier)).toEqual([
      { ...listed('bob'), readAt: 2000 }
    ])
  })

  it('keeps the earlier tasks, marked stale and with their own time, after a passing failure of the same account', () => {
    expect(syncedRepositories([failed('unavailable', 'alice')], earlier)).toEqual([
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
      expect(syncedRepositories([next], earlier)).toEqual([{ ...next, readAt: null }])
  })
})

describe('followingRead', () => {
  const expired = { ...listed('ada'), expired: true }

  it('reads reused lists past their freshness again once, keeping Done as asked', () => {
    expect(followingRead({ done: false, reread: 'none' }, [expired])).toEqual({
      done: false,
      reread: 'expired'
    })
    expect(followingRead({ done: true, reread: 'none' }, [listed('ada'), expired])).toEqual({
      done: true,
      reread: 'expired'
    })
    // Nothing expired, or the read was already Refresh or the background read: no further read.
    expect(followingRead({ done: false, reread: 'none' }, [listed('ada')])).toBe(null)
    expect(followingRead({ done: false, reread: 'expired' }, [expired])).toBe(null)
    expect(followingRead({ done: false, reread: 'all' }, [expired])).toBe(null)
  })
})

const task = (number: number, updatedAt: string): Task => ({
  number,
  title: `Task ${number}`,
  excerpt: '',
  url: `https://github.com/acme/app/issues/${number}`,
  closed: false,
  updatedAt,
  stage: 'TODO',
  author: null,
  assignees: [],
  pullRequests: [],
  branches: []
})
const withTodo = (repository: TaskRepository, tasks: Task[]): BoardRepository =>
  repository.status === 'listed'
    ? {
        ...repository,
        readAt: 2000,
        stages: { ...repository.stages, TODO: { ...empty, tasks, total: tasks.length } }
      }
    : { ...repository, readAt: null }

describe('details', () => {
  const v1 = task(7, '2026-12-13T10:00:00Z')
  const repository = withTodo(listed('ada'), [v1])
  const board = [repository]
  const identity = detailsIdentity(repository, v1) ?? ''
  const read: DetailsState = { status: 'read', body: 'Body.', excerpt: 'Body.' }

  it('are another read for another account, field, stage or version of the task', () => {
    const others = [
      detailsIdentity(withTodo(listed('lin'), [v1]), v1),
      detailsIdentity({ ...repository, field: 'Status' }, v1),
      detailsIdentity(repository, { ...v1, stage: 'DONE' }),
      detailsIdentity(repository, { ...v1, updatedAt: '2026-12-14T10:00:00Z' }),
      detailsIdentity({ ...repository, id: 'acme/other' }, v1)
    ]
    expect(new Set([identity, ...others]).size).toBe(6)
    expect(detailsIdentity({ ...failed('unavailable', 'ada'), readAt: null }, v1)).toBe(null)
  })

  it('are kept only for tasks still listed as read, and never after a failure', () => {
    const failure: DetailsState = { status: 'failed', message: 'gh couldn’t reach github.com.' }
    expect(keptDetails({ [identity]: read }, board)).toEqual({ [identity]: read })
    expect(keptDetails({ [identity]: { status: 'reading' } }, board)).toEqual({
      [identity]: { status: 'reading' }
    })
    expect(keptDetails({ [identity]: failure }, board)).toEqual({})
    // Updated on GitHub, gone from the board, or listed for another account: let go.
    expect(
      keptDetails({ [identity]: read }, [
        withTodo(listed('ada'), [{ ...v1, updatedAt: '2026-12-14T10:00:00Z' }])
      ])
    ).toEqual({})
    expect(keptDetails({ [identity]: read }, [withTodo(listed('ada'), [])])).toEqual({})
    expect(keptDetails({ [identity]: read }, [withTodo(listed('lin'), [v1])])).toEqual({})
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
