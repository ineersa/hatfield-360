import { expect, type Page, test } from '@playwright/test'
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { editor, openFile, showView } from './editor-page'
import { makeTempDir, saveScreenshot, withApp, writeSettings } from './launch-app'
import { seedWorkspace } from './workspace-seed'

// No Phpactor is installed for these tests, and none is faked: PATH holds an empty folder. Nothing
// here waits on a language server's own work.

const PHPACTOR_MISSING =
  "phpactor isn't installed. Install it so `phpactor` is on the PATH the app starts with, then choose Recheck in Settings → Language servers."

const phpRow = (page: Page) =>
  page
    .getByRole('region', { name: 'Language servers' })
    .getByRole('listitem', { name: 'PHP language server' })
const choice = (page: Page, name: 'Intelephense' | 'Phpactor') =>
  phpRow(page).getByRole('radiogroup', { name: 'PHP server' }).getByRole('radio', { name })
const licence = (page: Page) =>
  phpRow(page).getByRole('group', { name: 'Intelephense licence key' })

const openSettings = (page: Page) =>
  page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Settings' }).click()

const savedSettings = async (userData: string): Promise<unknown> =>
  JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))

test('the PHP server is Intelephense until Phpactor is chosen by keyboard, which is saved, shown missing with a recheck and no licence, kept over a restart and reset', async () => {
  const [dir, cleanDir] = await makeTempDir('php-server-choice')
  const [home, bin] = [join(dir, 'home'), join(dir, 'bin')]
  await Promise.all([mkdir(home), mkdir(bin)])
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const launch = { userDataDir: userData, env: { PATH: bin, HOME: home } }
  try {
    await withApp(async (app, page) => {
      await openSettings(page)
      await expect(choice(page, 'Intelephense')).toBeChecked()
      await expect(phpRow(page)).toContainText('Comes with the app')
      await expect(licence(page)).toContainText('Licence key: none found')

      await choice(page, 'Intelephense').focus()
      await page.keyboard.press('ArrowRight')
      // Shown once main has saved it.
      await expect(choice(page, 'Phpactor')).toBeChecked()
      expect(await savedSettings(userData)).toMatchObject({
        'languageServers.php.server': 'phpactor'
      })
      await expect(phpRow(page)).toContainText(PHPACTOR_MISSING)
      await expect(phpRow(page)).toContainText(
        'Needs Phpactor 2025.10.17.0 or newer. Its version is checked when a PHP file starts it, never here.'
      )
      await expect(phpRow(page)).toContainText(
        "PHP's options in language-servers.json are Intelephense's and never reach it."
      )
      await expect(licence(page)).toHaveCount(0)
      await expect(phpRow(page)).not.toContainText('Comes with the app')

      // Rechecking finds nothing new on this PATH, and never falls back to Intelephense.
      await phpRow(page).getByRole('button', { name: 'Recheck' }).focus()
      await page.keyboard.press('Enter')
      await expect(phpRow(page)).toContainText(PHPACTOR_MISSING)
      await expect(choice(page, 'Phpactor')).toBeChecked()

      // At a narrow window the row wraps instead of scrolling the page sideways.
      await page.evaluate(
        "void (window.resized = new Promise((resolve) => addEventListener('resize', resolve, { once: true })))"
      )
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setContentSize(520, 700)
      )
      await page.evaluate('window.resized')
      await phpRow(page).scrollIntoViewIfNeeded()
      expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(
        await page.evaluate('window.innerWidth')
      )
      await saveScreenshot(page, 'php-server-phpactor-missing-narrow')
    }, launch)

    await withApp(async (_app, page) => {
      await openSettings(page)
      await expect(choice(page, 'Phpactor')).toBeChecked()
      await expect(phpRow(page)).toContainText(PHPACTOR_MISSING)

      // Searching Settings for Phpactor, or its setting's key, finds the PHP row and nothing else.
      const gpu = page.getByRole('checkbox', { name: 'Terminal GPU rendering' })
      const search = page.getByRole('searchbox', { name: 'Search settings' })
      for (const query of ['phpactor', 'languageServers.php.server']) {
        await search.fill(query)
        await expect(choice(page, 'Phpactor')).toBeVisible()
        await expect(gpu).toBeHidden()
      }
      await search.press('Escape')
      await expect(search).toHaveValue('')
      await phpRow(page).getByRole('button', { name: 'Reset PHP server' }).click()
      await expect(choice(page, 'Intelephense')).toBeChecked()
      expect(await savedSettings(userData)).not.toHaveProperty('languageServers.php.server')
      await expect(phpRow(page)).toContainText('Comes with the app')
      await expect(licence(page)).toContainText('Licence key: none found')
    }, launch)
  } finally {
    await cleanUserData()
    await cleanDir()
  }
})

test("a settings.json main can't parse at launch locks the PHP server on the one in force, and a save is refused without switching", async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const broken = '{ "languageServers.php.server": "phpactor", '
  await writeFile(join(userData, 'settings.json'), broken)
  try {
    await withApp(
      async (_app, page) => {
        await openSettings(page)
        // Nothing was ever read from the file, so the default is in force.
        await expect(choice(page, 'Intelephense')).toBeChecked()
        await expect(choice(page, 'Intelephense')).toBeDisabled()
        await expect(choice(page, 'Phpactor')).toBeDisabled()
        const refused = await page.evaluate(
          "window.desktop.updateSetting('languageServers.php.server', 'phpactor').then(() => 'saved', (error) => error.message)"
        )
        expect(refused).toContain('settings.json has errors')
        await expect(choice(page, 'Intelephense')).toBeChecked()
        await expect(phpRow(page)).toContainText('Comes with the app')
        expect(await readFile(join(userData, 'settings.json'), 'utf8')).toBe(broken)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
  }
})

test("a PHP file with Phpactor chosen but missing starts no server, Intelephense least of all, and is served by Intelephense once it's chosen again", async () => {
  const [dir, cleanDir] = await makeTempDir('php-server-switch')
  const real = await realpath(dir)
  const [project, home, bin] = [join(real, 'project'), join(real, 'home'), join(real, 'bin')]
  await Promise.all([mkdir(project), mkdir(home), mkdir(bin)])
  await writeFile(join(project, 'index.php'), '<?php\n\necho "hello";\n')
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({ 'languageServers.php.server': 'phpactor' })
  )
  try {
    await withApp(
      async (app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'project', 'index.php')
        await expect(editor(page)).toContainText('echo "hello";')
        const bell = page.getByRole('navigation', { name: 'Tool windows' })
        await bell.getByRole('button', { name: 'Notifications (1)' }).click()
        const panel = page.getByRole('complementary', { name: 'Notifications panel' })
        await expect(panel).toContainText('No Phpactor language server')
        await expect(panel).toContainText(PHPACTOR_MISSING)
        // Main answered that nothing runs: no server's status, and no server log was started.
        const footer = page.locator('footer')
        await expect(footer).not.toContainText('language server')
        const logs = join(
          await app.evaluate(({ app: electron }) => electron.getPath('logs')),
          'language-servers'
        )
        expect(await readdir(logs).catch(() => [])).toEqual([])

        // Chosen again, Intelephense serves the open file without reopening it.
        await openSettings(page)
        await phpRow(page).locator('label', { hasText: 'Intelephense' }).click()
        await expect(choice(page, 'Intelephense')).toBeChecked()
        await showView(page, 'Files')
        await expect(footer).toContainText('PHP language server')
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
  }
})

test('with settings.json unreadable, Settings lists every language server and PHP files start none, in fixed words, until it can be read', async () => {
  const [dir, cleanDir] = await makeTempDir('php-server-unreadable')
  const real = await realpath(dir)
  const [project, home, bin] = [join(real, 'project'), join(real, 'home'), join(real, 'bin')]
  await Promise.all([mkdir(project), mkdir(home), mkdir(bin)])
  await writeFile(join(project, 'index.php'), '<?php\n\necho "hello";\n')
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  // A folder where the file should be: reading it fails, with an error that names its path.
  const settingsFile = join(userData, 'settings.json')
  await mkdir(settingsFile)
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'project', 'index.php')
        await expect(editor(page)).toContainText('echo "hello";')
        const answer = await page.evaluate(
          `window.desktop.connectLanguageServer(${JSON.stringify(join(project, 'index.php'))}, 'php').then((result) => result.kind, (error) => error.message)`
        )
        expect(answer).toContain(
          'Settings couldn’t be read, so no PHP language server was started.'
        )
        expect(answer).not.toContain(userData)
        const footer = page.locator('footer')
        await expect(footer).not.toContainText('language server')

        await openSettings(page)
        const section = page.getByRole('region', { name: 'Language servers' })
        await expect(
          section.getByRole('listitem', { name: 'TypeScript language server' })
        ).toContainText('Comes with the app')
        await expect(section.getByRole('listitem', { name: 'Go language server' })).toContainText(
          "gopls isn't installed."
        )
        await expect(phpRow(page)).toContainText(
          'Settings couldn’t be read, so no PHP language server is started.'
        )
        await expect(phpRow(page).getByRole('radiogroup', { name: 'PHP server' })).toHaveCount(0)
        await expect(licence(page)).toHaveCount(0)

        // Once main reads settings (a save reads them at once), the open file and the row catch up
        // though the PHP server is the default it would have been anyway.
        await rm(settingsFile, { recursive: true })
        await writeSettings(userData, '{}')
        expect(
          await page.evaluate(
            "window.desktop.updateSetting('languageServers.php.server', 'intelephense').then(() => 'saved', (error) => error.message)"
          )
        ).toBe('saved')
        await expect(choice(page, 'Intelephense')).toBeChecked()
        await expect(phpRow(page)).toContainText('Comes with the app')
        await showView(page, 'Files')
        await expect(footer).toContainText('PHP language server')
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
  }
})
