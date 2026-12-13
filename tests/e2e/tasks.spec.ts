import { expect, test } from '@playwright/test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

test('the Tasks view lists the workspace projects without a usable task workflow, asking GitHub nothing', async () => {
  const [dir, cleanup] = await makeTempDir('tasks')
  const root = await realpath(dir)
  const plain = join(root, 'plain-project')
  const elsewhere = join(root, 'elsewhere-project')
  // An empty home: the user's own ~/.hatfield/settings.yaml stays out of the test.
  const home = join(root, 'home')
  await mkdir(plain)
  await mkdir(home)
  await mkdir(join(elsewhere, '.hatfield'), { recursive: true })
  await writeFile(
    join(elsewhere, '.hatfield', 'settings.yaml'),
    'extensions:\n  settings:\n    task_workflow:\n      repository: git.example.com/team/app\n'
  )
  const [userData, cleanUserData] = await seedWorkspace([
    { path: plain, kind: 'project' },
    { path: elsewhere, kind: 'project' }
  ])
  try {
    await withApp(
      async (_app, page) => {
        const views = page.getByRole('navigation', { name: 'Views' })
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(views.getByRole('button', { name: 'Tasks', exact: true })).toHaveAttribute(
          'aria-expanded',
          'true'
        )
        const main = page.getByRole('main', { name: 'Tasks' })
        await expect(main.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible()
        await expect(main).toContainText('No project in this workspace has a task workflow')

        const panel = page.getByRole('complementary', { name: 'Tasks panel' })
        const unconfigured = panel.getByRole('group', { name: 'Without a task workflow' })
        await expect(unconfigured).toContainText('plain-project')
        // A host other than GitHub's is refused before gh, which holds the user's credentials, runs.
        await expect(unconfigured).toContainText(
          'task_workflow.repository names a host other than github.com or a ghe.com tenant.'
        )
        await expect(panel.getByRole('button', { name: /^Current workspace/ })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await saveScreenshot(page, 'tasks-unconfigured')

        // Its side panel is its own: hiding it leaves the Agents panel alone.
        await panel.getByRole('button', { name: 'Hide Side Panel' }).click()
        await expect(panel).toHaveCount(0)
        await expect(main).toBeVisible()
        await views.getByRole('button', { name: 'Agents', exact: true }).click()
        await expect(page.getByRole('complementary', { name: 'Agents panel' })).toBeVisible()
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(page.getByRole('complementary', { name: 'Tasks panel' })).toHaveCount(0)
        await expect(main).toContainText('No project in this workspace has a task workflow')
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
