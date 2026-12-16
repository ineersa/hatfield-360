import { expect, test } from '@playwright/test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { git } from './git-repository'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const workflow = (repository: string): string =>
  `extensions:\n  settings:\n    task_workflow:\n      repository: ${repository}\n`

/** The folders Start agent would offer for the repository, as the renderer asks main for them. */
const destinations = (repository: string) =>
  `window.desktop.taskDestinations(${JSON.stringify(repository)}).then((read) => read.destinations)`
const refusal = (repository: string) =>
  `window.desktop.taskDestinations(${JSON.stringify(repository)}).then(() => 'read', (error) => error.message)`

test('Start agent is offered only in the workspace folders whose own settings name the task’s repository, asking GitHub nothing', async () => {
  const [dir, cleanup] = await makeTempDir('task-links')
  const root = await realpath(dir)
  const home = join(root, 'home')
  await mkdir(home)
  // A repository with a linked worktree, both naming team/app.
  const app = join(root, 'one', 'app')
  await mkdir(join(root, 'one'))
  git(join(root, 'one'), 'init', '-q', '-b', 'main', app)
  await mkdir(join(app, '.hatfield'))
  await writeFile(join(app, '.hatfield', 'settings.yaml'), workflow('team/app'))
  git(app, 'add', '.hatfield')
  git(app, 'commit', '-q', '-m', 'workflow')
  const feature = join(root, 'one', 'app-feature')
  git(app, 'worktree', 'add', '-q', '-b', 'task/issue-7', feature)
  // The same folder name in another project, and a project naming another repository.
  const twin = join(root, 'two', 'app')
  await mkdir(join(twin, '.hatfield'), { recursive: true })
  await writeFile(join(twin, '.hatfield', 'settings.yaml'), workflow('team/app'))
  const other = join(root, 'other')
  await mkdir(join(other, '.hatfield'), { recursive: true })
  await writeFile(join(other, '.hatfield', 'settings.yaml'), workflow('team/other'))
  // The user's own settings name team/app for every folder; a project without its own names nothing.
  await mkdir(join(home, '.hatfield'))
  await writeFile(join(home, '.hatfield', 'settings.yaml'), workflow('team/app'))
  const bare = join(root, 'bare')
  await mkdir(bare)
  const [userData, cleanUserData] = await seedWorkspace([
    { path: app, kind: 'project' },
    { path: twin, kind: 'project' },
    { path: other, kind: 'project' },
    { path: bare, kind: 'project' }
  ])
  try {
    await withApp(
      async (_app, page) => {
        expect(await page.evaluate(destinations('team/app'))).toEqual([
          { project: app, cwd: app, name: 'app', branch: 'main' },
          { project: app, cwd: feature, name: 'app-feature', branch: 'task/issue-7' },
          { project: twin, cwd: twin, name: 'app', branch: null }
        ])
        // Named by no project, as a repository only pinned in the GitHub view: nowhere to start.
        expect(await page.evaluate(destinations('team/pinned'))).toEqual([])
        // Not a repository the board could name: refused before anything is read.
        expect(await page.evaluate(refusal('team/app; touch pwned'))).toContain(
          'Invalid task repository.'
        )
        expect(await page.evaluate(refusal('git.example.com/team/app'))).toContain(
          'Invalid task repository.'
        )
        expect(await page.evaluate(refusal(join(app, '..', '..')))).toContain(
          'Invalid task repository.'
        )
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
