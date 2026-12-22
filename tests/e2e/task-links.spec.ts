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
  `window.desktop.taskDestinations(${JSON.stringify(repository)})`
const refusal = (repository: string) =>
  `window.desktop.taskDestinations(${JSON.stringify(repository)}).then(() => 'read', (error) => error.message)`
const launchRefusal = (request: object) =>
  `window.desktop.launchAgent(${JSON.stringify(request)}).then(() => 'started', (error) => error.message)`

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
        const read = await page.evaluate<{ generation: number; destinations: unknown }>(
          destinations('team/app')
        )
        expect(read.destinations).toEqual([
          { project: app, cwd: app, name: 'app', branch: 'main' },
          { project: app, cwd: feature, name: 'app-feature', branch: 'task/issue-7' },
          { project: twin, cwd: twin, name: 'app', branch: null }
        ])
        // Named by no project, as a repository only added to Tasks: nowhere to start.
        expect(
          await page.evaluate(`${destinations('team/added')}.then((r) => r.destinations)`)
        ).toEqual([])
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

        const unlistedTask = {
          repository: 'team/app',
          number: 7,
          confirmation: 'unlisted-token',
          viewer: 'octo',
          field: 'Workflow',
          stage: 'TODO',
          updatedAt: '2026-12-20T00:00:00Z'
        }
        // Malformed or mixed task launch targets are refused and never fall back to an empty launch.
        for (const target of [
          { project: app, cwd: app, task: null },
          { project: app, cwd: app, generation: read.generation, task: { prompt: 'do evil' } },
          { project: app, cwd: app, generation: read.generation, task: unlistedTask, restore: {} }
        ]) {
          expect(
            await page.evaluate(launchRefusal({ provider: 'hatfield', target, cols: 80, rows: 24 }))
          ).toMatch(/Invalid (agent launch|task) request\./)
        }
        // Valid shape, but not confirmed on the board: refused before spawning anything.
        const taskLaunch = {
          provider: 'hatfield',
          target: { project: app, cwd: app, generation: read.generation, task: unlistedTask },
          cols: 80,
          rows: 24
        }
        expect(await page.evaluate(launchRefusal(taskLaunch))).toContain(
          'The task is no longer listed for this account. Refresh the board and try again.'
        )

        // Turning GitHub off keeps Tasks destinations and task launch validation working.
        await page.evaluate(`window.desktop.updateSetting('github.enabled', false)`)
        expect(
          await page.evaluate(`${destinations('team/app')}.then((r) => r.destinations)`)
        ).toHaveLength(3)
        expect(await page.evaluate(launchRefusal(taskLaunch))).toContain(
          'The task is no longer listed for this account. Refresh the board and try again.'
        )

        // Turning Tasks off refuses both task destinations and task launches before reading anything.
        await page.evaluate(`window.desktop.updateSetting('tasks.enabled', false)`)
        expect(await page.evaluate(refusal('team/app'))).toContain(
          'Tasks is turned off in Settings.'
        )
        expect(await page.evaluate(launchRefusal(taskLaunch))).toContain(
          'Tasks is turned off in Settings.'
        )
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
