import { expect, it } from 'vitest'
import type { Worktree } from '../../shared/worktree-api'
import { catalogScopes } from './catalog-scopes'

const tree = (path: string, project: boolean): Worktree => ({
  path,
  name: path.split('/').at(-1) ?? path,
  branch: 'main',
  head: 'abc',
  project,
  locked: false,
  prunable: false
})

const folder = (path: string, multiRepo: boolean) => ({
  kind: 'project' as const,
  path,
  name: path,
  missing: false,
  multiRepo,
  excluded: []
})

it("reads project folders and a multi-repo folder's repositories, never linked worktrees", () => {
  const scopes = catalogScopes(
    [folder('/app', false), folder('/ws', true)],
    [
      { folder: '/app', status: 'git', worktrees: [tree('/app', true), tree('/app-wt', false)] },
      {
        folder: '/ws',
        status: 'not-git',
        repositories: [
          {
            folder: '/ws/api',
            status: 'git',
            worktrees: [tree('/ws/api', false), tree('/ws/api-wt', false)]
          },
          { folder: '/ws/broken', status: 'error', message: 'not readable' }
        ]
      }
    ]
  )
  expect([...scopes]).toEqual([
    ['/app', '/app'],
    ['/ws', '/ws'],
    ['/ws/api', '/ws'],
    ['/ws/broken', '/ws']
  ])
})
