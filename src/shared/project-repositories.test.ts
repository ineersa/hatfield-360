import { describe, expect, it } from 'vitest'
import { sandboxRoots } from './agent-sandboxes'
import { sessionWorktree } from './project-repositories'
import type { ProjectWorktrees, Worktree } from './worktree-api'

const tree = (path: string, branch: string, project: boolean): Worktree => ({
  path,
  name: path.split('/').at(-1) ?? path,
  branch,
  head: 'abc1234',
  project,
  locked: false,
  prunable: false
})

const project: ProjectWorktrees = {
  folder: '/w/app',
  status: 'git',
  worktrees: [tree('/w/app', 'main', true), tree('/w/app-feature', 'feature', false)],
  repositories: [
    { folder: '/w/app/lib', status: 'git', worktrees: [tree('/w/app/lib', 'lib-dev', false)] }
  ]
}

const at = (cwd: string, worktree: string | null = null) => ({ cwd, worktree })

describe('sessionWorktree', () => {
  it('finds the innermost working tree holding the session', () => {
    expect(sessionWorktree(project, at('/w/app/src'))?.branch).toBe('main')
    expect(sessionWorktree(project, at('/w/app/lib/src'))?.branch).toBe('lib-dev')
    expect(sessionWorktree(project, at('/w/app-feature', '/w/app-feature'))?.branch).toBe('feature')
  })

  it('trusts the placement main resolved over a symlinked cwd', () => {
    expect(sessionWorktree(project, at('/link/app'))?.branch).toBe('main')
    expect(sessionWorktree(project, at('/link/feature', '/w/app-feature'))?.branch).toBe('feature')
  })

  it('names no branch it cannot place', () => {
    expect(sessionWorktree(project, at('/link/gone', '/w/gone'))).toBeNull()
    expect(sessionWorktree(undefined, at('/w/app'))).toBeNull()
  })
})

it('offers the parent and repository sandboxes in an external worktree but not those of its siblings', () => {
  const trees: ProjectWorktrees = {
    ...project,
    repositories: [
      { folder: '/w/app/api', status: 'git', worktrees: [tree('/tmp/api-fix', 'fix', false)] },
      { folder: '/w/app/web', status: 'git', worktrees: [tree('/tmp/web-fix', 'fix', false)] }
    ]
  }
  expect(sandboxRoots('/w/app', '/tmp/api-fix', trees)).toEqual([
    '/w/app',
    '/w/app/api',
    '/tmp/api-fix'
  ])
})
