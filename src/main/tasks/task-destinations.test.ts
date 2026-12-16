import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { taskDestinations } from './task-destinations'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'task-destinations-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function folder(path: string, settings: string | null): string {
  const full = join(root, path)
  mkdirSync(join(full, '.hatfield'), { recursive: true })
  if (settings !== null) writeFileSync(join(full, '.hatfield', 'settings.yaml'), settings)
  return full
}

const workflow = (repository: string): string =>
  `extensions:\n  settings:\n    task_workflow:\n      repository: ${repository}\n`

const tree = (path: string, branch: string | null, project: boolean) => ({
  path,
  name: path.split('/').at(-1) ?? path,
  branch,
  head: 'abc',
  project,
  locked: false,
  prunable: false
})

describe('taskDestinations', () => {
  it('names each folder whose own settings name the repository, with its branch, never by folder name', async () => {
    const app = folder('one/app', workflow('Team/App'))
    const feature = folder('one/app-feature', workflow('team/app'))
    // Same folder name, another project: told apart by path.
    const twin = folder('two/app', workflow('team/app'))
    const other = folder('three/app', workflow('team/other'))
    const broken = folder('four/app', 'extensions: [')
    const projects: ProjectWorktrees[] = [
      {
        folder: app,
        status: 'git',
        worktrees: [tree(app, 'main', true), tree(feature, 'task/issue-7', false)]
      },
      { folder: twin, status: 'not-git' },
      { folder: other, status: 'git', worktrees: [tree(other, 'main', true)] },
      { folder: broken, status: 'not-git' }
    ]

    expect(await taskDestinations('team/app', projects)).toEqual([
      { project: app, cwd: app, name: 'app', branch: 'main' },
      { project: app, cwd: feature, name: 'app-feature', branch: 'task/issue-7' },
      { project: twin, cwd: twin, name: 'app', branch: null }
    ])
  })

  it('names nothing for a repository no project names, such as one only pinned', async () => {
    const app = folder('five/app', workflow('team/app'))
    expect(await taskDestinations('team/pinned', [{ folder: app, status: 'not-git' }])).toEqual([])
  })

  it('tells a ghe.com tenant’s repository from github.com’s of the same name', async () => {
    const tenant = folder('six/app', workflow('acme.ghe.com/team/app'))
    const projects: ProjectWorktrees[] = [{ folder: tenant, status: 'not-git' }]
    expect(await taskDestinations('team/app', projects)).toEqual([])
    expect(await taskDestinations('acme.ghe.com/team/app', projects)).toEqual([
      { project: tenant, cwd: tenant, name: 'app', branch: null }
    ])
  })

  it('names a checkout reached by several paths once, by the path launches accept, with its branch', async () => {
    const real = folder('seven/app', workflow('team/app'))
    const alias = join(root, 'seven', 'alias')
    symlinkSync(real, alias)
    // The workspace names the link; git lists the resolved checkout.
    const projects: ProjectWorktrees[] = [
      { folder: alias, status: 'git', worktrees: [tree(real, 'main', true)] }
    ]
    expect(await taskDestinations('team/app', projects)).toEqual([
      { project: alias, cwd: alias, name: 'alias', branch: 'main' }
    ])
  })
})
