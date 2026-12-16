import { expect, test } from '@playwright/test'
import { accessSync, constants } from 'node:fs'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { git } from './git-repository'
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

test('the Tasks view follows the workspace’s projects without a refresh, and forgets them when it empties', async () => {
  const [dir, cleanup] = await makeTempDir('tasks-scope')
  const root = await realpath(dir)
  const apps = join(root, 'apps')
  const api = join(apps, 'api')
  const home = join(root, 'home')
  await mkdir(home)
  await mkdir(apps)
  git(apps, 'init', '-q', '-b', 'main', api)
  await mkdir(join(api, '.hatfield'))
  // Refused before gh runs: the test never reaches GitHub.
  await writeFile(
    join(api, '.hatfield', 'settings.yaml'),
    'extensions:\n  settings:\n    task_workflow:\n      repository: git.example.com/team/api\n'
  )
  const [userData, cleanUserData] = await seedWorkspace([{ path: apps, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        const views = page.getByRole('navigation', { name: 'Views' })
        const panel = page.getByRole('complementary', { name: 'Tasks panel' })
        const unconfigured = panel.getByRole('group', { name: 'Without a task workflow' })
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(unconfigured.getByRole('paragraph')).toHaveText(['apps'])

        // Marked as multi-repo, the folder's repository is a project of its own.
        await views.getByRole('button', { name: 'Agents', exact: true }).click()
        const folders = page.getByRole('list', { name: 'Workspace folders' })
        await folders.getByRole('listitem', { name: 'apps' }).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Mark as Multi-Repo Folder' }).click()
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(unconfigured.getByRole('paragraph')).toHaveText([
          'apitask_workflow.repository names a host other than github.com or a ghe.com tenant.'
        ])

        // An emptied workspace shows the welcome screen; the panel keeps nothing of the old one.
        await views.getByRole('button', { name: 'Agents', exact: true }).click()
        await folders.getByRole('listitem', { name: 'apps' }).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Remove from Workspace' }).click()
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(page.getByRole('main', { name: 'Tasks' })).toContainText('has no folders yet')
        await expect(unconfigured).toHaveCount(0)
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})

test('the Tasks board opens on active work grouped by project, keeps its choices, and main refuses reads it didn’t confirm', async () => {
  const [dir, cleanup] = await makeTempDir('tasks-controls')
  const root = await realpath(dir)
  const plain = join(root, 'plain-project')
  const home = join(root, 'home')
  await mkdir(plain)
  await mkdir(home)
  const [userData, cleanUserData] = await seedWorkspace([{ path: plain, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        const views = page.getByRole('navigation', { name: 'Views' })
        const main = page.getByRole('main', { name: 'Tasks' })
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(main).toContainText('No project in this workspace has a task workflow')
        const showDone = main.getByRole('button', { name: 'Show done' })
        const grouped = main.getByRole('button', { name: 'Group by project' })
        await expect(showDone).toHaveAttribute('aria-pressed', 'false')
        await expect(grouped).toHaveAttribute('aria-pressed', 'true')
        await expect(main.getByText('0 active', { exact: true })).toBeVisible()
        await saveScreenshot(page, 'tasks-controls')

        await showDone.click()
        await grouped.click()
        const search = main.getByRole('textbox', { name: 'Find a task' })
        await search.fill('rotate keys')
        await views.getByRole('button', { name: 'Agents', exact: true }).click()
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(showDone).toHaveAttribute('aria-pressed', 'true')
        await expect(grouped).toHaveAttribute('aria-pressed', 'false')
        // A search belongs to the tasks it was typed for: it isn't kept past leaving the view.
        await expect(search).toHaveValue('')

        // The renderer can't name what main reads: a malformed request is refused, and a task of a
        // repository no board read confirmed is read for no one.
        const asked = {
          repository: 'acme/app',
          number: 7,
          confirmation: '0123456789abcdef0123456789abcdef',
          viewer: 'octo',
          field: 'Workflow',
          stage: 'TODO',
          updatedAt: '2026-12-13T10:00:00Z'
        }
        // Evaluated as text: the requests are deliberately outside DesktopApi's types.
        const answers: unknown = await page.evaluate(`(async () => ({
          board: await window.desktop
            .readTaskBoard({ done: true, reread: 'everything' })
            .then(() => 'read', () => 'refused'),
          unconfirmed: await window.desktop.readTaskDetails(${JSON.stringify(asked)}),
          malformed: await window.desktop.readTaskDetails(${JSON.stringify({ ...asked, number: -1 })})
        }))()`)
        expect(answers).toEqual({
          board: 'refused',
          unconfirmed: {
            status: 'unavailable',
            message: 'Refresh the board, then open the task again.'
          },
          malformed: { status: 'failed', message: 'The issue couldn’t be read.' }
        })
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})

test('History opens beside the board with a search of its own, and main reads nothing it didn’t confirm or show', async () => {
  const [dir, cleanup] = await makeTempDir('tasks-history')
  const root = await realpath(dir)
  const plain = join(root, 'plain-project')
  const home = join(root, 'home')
  await mkdir(plain)
  await mkdir(home)
  const [userData, cleanUserData] = await seedWorkspace([{ path: plain, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        const views = page.getByRole('navigation', { name: 'Views' })
        const main = page.getByRole('main', { name: 'Tasks' })
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        const switcher = main.getByRole('tablist', { name: 'Tasks view' })
        await expect(switcher.getByRole('tab', { name: 'Board' })).toHaveAttribute(
          'aria-selected',
          'true'
        )
        const find = main.getByRole('textbox', { name: 'Find a task' })
        await find.fill('rotate keys')

        await switcher.getByRole('tab', { name: 'History' }).click()
        await expect(switcher.getByRole('tab', { name: 'History' })).toHaveAttribute(
          'aria-selected',
          'true'
        )
        await expect(main).toContainText('No project in this scope has a task workflow')
        const search = main.getByRole('textbox', {
          name: 'Search completed tasks in Current workspace'
        })
        await expect(search).toHaveValue('')
        await search.fill('login')
        await saveScreenshot(page, 'tasks-history-empty')

        // Each search is its own: the board's stays the board's.
        await switcher.getByRole('tab', { name: 'History' }).press('ArrowRight')
        await expect(switcher.getByRole('tab', { name: 'Board' })).toBeFocused()
        await expect(find).toHaveValue('rotate keys')
        await switcher.getByRole('tab', { name: 'Board' }).click()
        await switcher.getByRole('tab', { name: 'History' }).click()
        await expect(search).toHaveValue('login')
        // Leaving the view forgets what History read, search and all.
        await views.getByRole('button', { name: 'Agents', exact: true }).click()
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(search).toHaveValue('')
        // History answered for the window; on the board it opens no session of its own meanwhile.
        await expect(main).toContainText('No project in this scope has a task workflow')
        await switcher.getByRole('tab', { name: 'Board' }).click()
        await expect(find).toBeVisible()

        // The renderer names a session and rows it was shown, never a cursor or a repository main
        // didn't confirm.
        const answers: unknown = await page.evaluate(`(async () => {
          const opened = await window.desktop.readTaskHistory({
            kind: 'open',
            scope: { kind: 'tracked' },
            repositories: [{ id: 'acme/app', confirmation: '0123456789abcdef0123456789abcdef' }]
          })
          const empty = await window.desktop.readTaskHistory({
            kind: 'open',
            scope: { kind: 'tracked' },
            repositories: []
          })
          return {
            opened,
            empty: { status: empty.status, rows: empty.rows, streams: empty.streams },
            cursor: await window.desktop
              .readTaskHistory({ kind: 'page', session: empty.session, cursor: 'Y3Vyc29y' })
              .then(() => 'read', () => 'refused'),
            other: await window.desktop.readTaskHistory({ kind: 'older', session: 'elsewhere', query: '' }),
            unshown: await window.desktop.readHistoryDetails({
              session: empty.session,
              repository: 'acme/app',
              number: 7,
              updatedAt: '2026-12-13T10:00:00Z'
            }),
            malformed: await window.desktop
              .readHistoryDetails({ session: empty.session, repository: 'acme/app', number: -1 })
              .then(() => 'read', () => 'refused')
          }
        })()`)
        expect(answers).toEqual({
          opened: {
            status: 'reset',
            message: 'The signed-in account, access or task settings changed; History started over.'
          },
          empty: { status: 'read', rows: [], streams: [] },
          cursor: 'refused',
          other: { status: 'stale' },
          unshown: {
            status: 'unavailable',
            message: 'History no longer shows this task. Show History again, then open it.'
          },
          malformed: 'refused'
        })
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})

/** The program the test's own PATH finds for `name`. */
function onPath(name: string): string {
  const found = (process.env['PATH'] ?? '')
    .split(delimiter)
    .map((folder) => join(folder, name))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  if (found === undefined) throw new Error(`${name} is not on PATH`)
  return found
}

test('History says why a project with a task workflow wasn’t read, rather than that it has none', async () => {
  const [dir, cleanup] = await makeTempDir('tasks-history-no-gh')
  const root = await realpath(dir)
  const app = join(root, 'app')
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  await mkdir(join(app, '.hatfield'), { recursive: true })
  await mkdir(home)
  await mkdir(bin)
  // git, sh and the login shell, nothing else: no gh, wherever the system keeps one.
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  await writeFile(
    join(app, '.hatfield', 'settings.yaml'),
    'extensions:\n  settings:\n    task_workflow:\n      repository: acme/app\n'
  )
  const [userData, cleanUserData] = await seedWorkspace([{ path: app, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        const views = page.getByRole('navigation', { name: 'Views' })
        const main = page.getByRole('main', { name: 'Tasks' })
        await views.getByRole('button', { name: 'Tasks', exact: true }).click()
        await expect(main).toContainText('app: gh, the GitHub CLI, is not on your shell’s PATH.')
        await main
          .getByRole('tablist', { name: 'Tasks view' })
          .getByRole('tab', { name: 'History' })
          .click()

        const unread =
          'app couldn’t be read: gh, the GitHub CLI, is not on your shell’s PATH. Install the GitHub CLI, then refresh.'
        await expect(main).toContainText(unread)
        await expect(main).toContainText('1 project not read')
        await expect(main).not.toContainText('No project in this scope has a task workflow')
        await expect(main.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible()
        await saveScreenshot(page, 'tasks-history-no-gh')

        // The project's own scope says the same.
        const panel = page.getByRole('complementary', { name: 'Tasks panel' })
        await panel.getByRole('button', { name: /^app/ }).click()
        await expect(
          main.getByRole('textbox', { name: 'Search completed tasks in app' })
        ).toBeVisible()
        await expect(main).toContainText(unread)
        await expect(main).not.toContainText('No project in this scope has a task workflow')
        // Refresh confirms the board again; without gh, the same reason stays.
        await main.getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(main).toContainText(unread)
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home, SHELL: join(bin, 'bash') } }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
