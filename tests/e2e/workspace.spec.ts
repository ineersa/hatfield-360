import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clickMenuItem } from './app-menu'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'

const workspaceFile = (userDataDir: string) =>
  join(userDataDir, 'workspaces', 'default.hatfield-workspace')

/** Checks the saved workspace holds `paths`, all of them projects. */
async function expectSavedFolders(userDataDir: string, paths: string[]): Promise<void> {
  const document: unknown = JSON.parse(await readFile(workspaceFile(userDataDir), 'utf8'))
  expect(document).toEqual({
    version: 1,
    folders: paths.map((path) => ({ path, kind: 'project' }))
  })
}

/** The OS folder picker can't be driven by Playwright (user-authorized for #8): answer it from the test. */
async function answerFolderPicker(app: ElectronApplication, folder: string | null): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (...args: unknown[]) => {
      Reflect.set(globalThis, 'folderPickerOptions', args.at(-1))
      return Promise.resolve({
        canceled: chosen === null,
        filePaths: chosen === null ? [] : [chosen]
      })
    }
  }, folder)
}

/** The options the app opened the folder picker with last. */
const folderPickerOptions = (app: ElectronApplication): Promise<unknown> =>
  app.evaluate((): unknown => Reflect.get(globalThis, 'folderPickerOptions'))

const folderList = (page: Page) => page.getByRole('list', { name: 'Workspace folders' })

test('File menu has the workspace actions', async () => {
  await withApp(async (app) => {
    const labels = await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()
        ?.items.find((item) => item.label === 'File')
        ?.submenu?.items.filter((item) => item.type !== 'separator')
        .map((item) => item.label)
    )
    expect(labels?.slice(0, -1)).toEqual([
      'Open Folder…',
      'New Workspace',
      'Open Workspace from File…',
      'Open Recent',
      'Save',
      'Add Folder to Workspace…',
      'Save Workspace As…',
      'Duplicate Workspace…',
      'Close Workspace',
      'Preferences'
    ])
  })
})

test('folders added from the empty state and the File menu are listed and saved once', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [projects, cleanProjects] = await makeTempDir('projects')
  const api = join(projects, 'api')
  const web = join(projects, 'web')
  const notes = join(projects, 'notes')
  // Repositories, so they are added as projects.
  for (const folder of [api, web]) execFileSync('git', ['init', '-q', '-b', 'main', folder])
  await mkdir(notes)
  try {
    await withApp(
      async (app, page) => {
        await expect(page.getByText('No folders in this workspace yet.')).toBeVisible()
        await saveScreenshot(page, 'workspace-empty')

        await answerFolderPicker(app, api)
        await page.getByRole('button', { name: 'Open Folder', exact: true }).click()
        await expect(folderList(page).getByRole('listitem', { name: 'api' })).toBeVisible()

        expect(await folderPickerOptions(app)).not.toHaveProperty('defaultPath')

        // The picker starts where the last folder was added from.
        await answerFolderPicker(app, web)
        await clickMenuItem(app, 'add-folder-to-workspace')
        // The menu opens the picker asynchronously: its options are read once it has answered.
        await expect(folderList(page).getByRole('listitem')).toHaveText(['apimain', 'webmain'])
        expect(await folderPickerOptions(app)).toMatchObject({ defaultPath: projects })

        // Adding a folder already in the workspace and cancelling the picker change nothing.
        await answerFolderPicker(app, api)
        await clickMenuItem(app, 'open-folder')
        await answerFolderPicker(app, null)
        await page.getByRole('button', { name: 'Add Folder to Workspace' }).click()
        await expect(folderList(page).getByRole('listitem')).toHaveText(['apimain', 'webmain'])
        await expectSavedFolders(userData, [api, web])

        await folderList(page).getByRole('listitem', { name: 'web' }).hover()
        await expect(page.getByRole('tooltip')).toHaveText(web)
        await saveScreenshot(page, 'workspace-folders')
        await page.mouse.move(0, 0)

        // A folder without git joins the Files view only, and the Agents view says so.
        await answerFolderPicker(app, notes)
        await page.getByRole('button', { name: 'Add Folder to Workspace' }).click()
        const added = page
          .getByRole('region', { name: 'Notification toasts' })
          .getByRole('status', { name: 'Added to Files' })
        await expect(added).toContainText("notes isn't a git repository")
        await expect(folderList(page).getByRole('listitem')).toHaveText(['apimain', 'webmain'])
        // Taking a toast's action closes it.
        await added.getByRole('button', { name: 'Show in Files' }).click()
        await expect(added).toHaveCount(0)
        await expect(
          page
            .getByRole('navigation', { name: 'Views' })
            .getByRole('button', { name: 'Files', exact: true })
        ).toHaveAttribute('aria-pressed', 'true')
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProjects()
  }
})

test('the workspace survives a restart, shows deleted folders as missing and removes folders', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [projects, cleanProjects] = await makeTempDir('projects')
  const kept = join(projects, 'kept')
  const deleted = join(projects, 'deleted')
  await mkdir(kept)
  await mkdir(join(userData, 'workspaces'), { recursive: true })
  await writeFile(
    workspaceFile(userData),
    JSON.stringify({ version: 1, folders: [{ path: kept }, { path: deleted }] })
  )
  try {
    await withApp(
      async (_app, page) => {
        await expect(folderList(page).getByRole('listitem')).toHaveText(['kept', 'deletedmissing'])
        await expect(
          folderList(page).getByRole('listitem', { name: 'deleted (missing)' })
        ).toBeVisible()
        await saveScreenshot(page, 'workspace-missing')

        await folderList(page).getByRole('listitem', { name: 'deleted (missing)' }).click({
          button: 'right'
        })
        await page.getByRole('menuitem', { name: 'Remove from Workspace' }).click()
        await expect(folderList(page).getByRole('listitem')).toHaveText(['kept'])
        await expectSavedFolders(userData, [kept])
      },
      { userDataDir: userData }
    )

    await rm(kept, { recursive: true })
    await withApp(
      async (_app, page) => {
        await expect(
          folderList(page).getByRole('listitem', { name: 'kept (missing)' })
        ).toBeVisible()
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProjects()
  }
})

test('an unreadable workspace file is moved aside and the workspace starts empty', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  await mkdir(join(userData, 'workspaces'), { recursive: true })
  await writeFile(workspaceFile(userData), '{"version":1,"folders":[{"pa')
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByText('No folders in this workspace yet.')).toBeVisible()
        const files = await readdir(join(userData, 'workspaces'))
        const aside = files.find((name) => name.startsWith('default.hatfield-workspace.corrupt-'))
        expect(aside).toBeDefined()
        expect(await readFile(join(userData, 'workspaces', aside ?? ''), 'utf8')).toBe(
          '{"version":1,"folders":[{"pa'
        )
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
  }
})

test('a workspace file from a newer app version is reported and left untouched', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const newer = '{"version":2,"folders":[],"layout":{}}'
  await mkdir(join(userData, 'workspaces'), { recursive: true })
  await writeFile(workspaceFile(userData), newer)
  try {
    await withApp(
      async (app, page) => {
        const panelAlert = page
          .getByRole('complementary', { name: 'Agents panel' })
          .getByRole('alert')
        await expect(panelAlert).toContainText('newer version of Hatfield 360')
        await answerFolderPicker(app, userData)
        await page.getByRole('button', { name: 'Add Folder to Workspace' }).click()
        await expect(
          page
            .getByRole('region', { name: 'Notification toasts' })
            .getByRole('alert', { name: 'Workspace' })
        ).toContainText('newer version of Hatfield 360')
        await expect(panelAlert).toContainText('newer version of Hatfield 360')
        expect(await readFile(workspaceFile(userData), 'utf8')).toBe(newer)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
  }
})
