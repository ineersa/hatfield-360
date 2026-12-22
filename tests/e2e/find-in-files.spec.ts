import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DOCUMENT_START,
  editor,
  item,
  lines,
  openFile,
  showView,
  tab,
  typeAtEnd
} from './editor-page'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const panel = (page: Page) => page.getByRole('complementary', { name: 'Find in Files panel' })
const searchText = (page: Page) => panel(page).getByRole('textbox', { name: 'Search text' })
const results = (page: Page) => panel(page).getByRole('listbox', { name: 'Results' })
const summary = (page: Page) => panel(page).getByRole('status')
const option = (page: Page, name: string) => panel(page).getByRole('button', { name })
/** The search's own summary, beside a replace's. */
const searchSummary = (page: Page) =>
  panel(page)
    .getByRole('status')
    .filter({ hasNotText: /replace/i })
const replaceReport = (page: Page) => panel(page).getByRole('status', { name: 'Replace result' })

/** A git project with the word in its own files, an ignored folder and a dependency. */
async function makeProject(): Promise<[string, () => Promise<void>]> {
  const [dir, cleanup] = await makeTempDir('find-in-files')
  const app = join(await realpath(dir), 'app')
  await mkdir(join(app, 'src'), { recursive: true })
  await mkdir(join(app, 'dist'))
  await mkdir(join(app, 'node_modules', 'lib'), { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', app])
  await writeFile(join(app, '.gitignore'), 'dist/\n')
  await writeFile(join(app, 'src', 'a.ts'), 'export const needle = 1\n')
  await writeFile(
    join(app, 'src', 'b.ts'),
    '// b\n\nexport const needle = 3\nexport const Needles = 4\n'
  )
  await writeFile(join(app, 'dist', 'out.js'), 'needle\n')
  await writeFile(join(app, 'node_modules', 'lib', 'index.js'), 'needle\n')
  return [app, cleanup]
}

test('Find in Files searches the workspace and opens a result at its match', async () => {
  const [app, cleanProject] = await makeProject()
  const [userData, cleanUserData] = await seedWorkspace([{ path: app, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        // The key works once the app is up.
        await expect(page.getByRole('complementary', { name: 'Agents panel' })).toBeVisible()
        await page.keyboard.press('ControlOrMeta+Shift+KeyF')
        await expect(searchText(page)).toBeFocused()
        await page.keyboard.type('needle')
        await expect(summary(page)).toHaveText('3 matches in 2 files')
        await expect(results(page).getByRole('option')).toHaveText([
          /export const needle = 1\s*1$/,
          /export const needle = 3\s*3$/,
          /export const Needles = 4\s*4$/
        ])

        // Options narrow it down; ignored files and dependencies only come in on request.
        await option(page, 'Match Case').click()
        await expect(summary(page)).toHaveText('2 matches in 2 files')
        await option(page, 'Include Non-Project Items').click()
        await expect(summary(page)).toHaveText('4 matches in 4 files')
        await panel(page).getByRole('textbox', { name: 'File mask' }).fill('*.ts')
        await expect(summary(page)).toHaveText('2 matches in 2 files')
        await saveScreenshot(page, 'find-in-files')

        // A file's matches fold away under its name and come back; the selected match stays selected.
        await results(page)
          .getByRole('option', { name: /^b\.ts line 3:/ })
          .click()
        await results(page).getByRole('button', { name: 'Collapse a.ts' }).click()
        await expect(results(page).getByRole('option')).toHaveText([/export const needle = 3/])
        await expect(results(page).getByRole('option', { selected: true })).toHaveAccessibleName(
          /^b\.ts line 3:/
        )
        // Open on a folded file's name opens that file, not the next one shown.
        await results(page)
          .getByRole('group', { name: 'a.ts' })
          .getByText('a.ts')
          .click({ button: 'right' })
        await page.getByRole('menuitem', { name: /^Open/ }).click()
        await expect(tab(page, 'a.ts')).toHaveAttribute('aria-selected', 'true')
        await results(page).getByRole('button', { name: 'Expand a.ts' }).click()
        await expect(results(page).getByRole('option')).toHaveCount(2)

        // Search Again picks up what changed on disk since.
        await writeFile(join(app, 'src', 'c.ts'), 'needle\n')
        await panel(page).getByRole('button', { name: 'Search Again' }).click()
        await expect(summary(page)).toHaveText('3 matches in 3 files')

        // Down from the box into the results, Enter opens the file with the match selected.
        await searchText(page).press('ArrowDown')
        await expect(results(page)).toBeFocused()
        await page.keyboard.press('ArrowDown')
        await expect(results(page).getByRole('option', { selected: true })).toHaveAccessibleName(
          /^b\.ts line 3:/
        )
        await page.keyboard.press('Enter')
        await expect(tab(page, 'b.ts')).toHaveAttribute('aria-selected', 'true')
        // The editor takes the keys once the file is in; typing replaces the selected match.
        await expect(editor(page)).toHaveClass(/\bfocused\b/)
        await page.keyboard.type('pin')
        await expect(tab(page, 'b.ts, unsaved')).toBeVisible()
        await page.keyboard.press('ControlOrMeta+S')
        await expect(tab(page, 'b.ts')).toBeVisible()
        expect(await readFile(join(app, 'src', 'b.ts'), 'utf8')).toBe(
          '// b\n\nexport const pin = 3\nexport const Needles = 4\n'
        )

        await option(page, 'Regex').click()
        await searchText(page).fill('needle(')
        await expect(panel(page).getByRole('alert')).toHaveText(
          'Invalid regular expression: unclosed group'
        )
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})

test("the key searches for the editor's selection from the Files view", async () => {
  const [app, cleanProject] = await makeProject()
  const [userData, cleanUserData] = await seedWorkspace([{ path: app, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'app main', 'src', 'a.ts')
        await expect(tab(page, 'a.ts')).toHaveAttribute('aria-selected', 'true')
        await lines(page).click()
        await page.keyboard.press(DOCUMENT_START)
        await page.keyboard.press('Shift+End')
        await page.keyboard.press('ControlOrMeta+Shift+KeyF')
        await expect(searchText(page)).toHaveValue('export const needle = 1')
        await expect(searchText(page)).toBeFocused()
        await expect(summary(page)).toHaveText('1 match in 1 file')
        // The editor stays beside the results.
        await expect(tab(page, 'a.ts')).toBeVisible()
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})

test('Find in Folder… searches only the folders chosen in the Files tree', async () => {
  const [app, cleanProject] = await makeProject()
  await mkdir(join(app, 'lib'))
  await writeFile(join(app, 'lib', 'c.ts'), 'export const needle = 5\n')
  const [userData, cleanUserData] = await seedWorkspace([{ path: app, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await item(page, 'app main').click()
        await item(page, 'lib').click()
        await page.keyboard.press('ControlOrMeta+Shift+KeyF')
        await expect(searchText(page)).toBeFocused()
        await expect(panel(page)).toContainText('In lib')
        await page.keyboard.type('needle')
        await expect(summary(page)).toHaveText('1 match in 1 file')

        // Cleared, the scope is the whole workspace again.
        await option(page, 'Search the Whole Workspace').click()
        await expect(summary(page)).toHaveText('4 matches in 3 files')

        await showView(page, 'Files')
        await item(page, 'src').click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Find in Folder…' }).click()
        await expect(searchText(page)).toBeFocused()
        await expect(panel(page)).toContainText('In src')
        await expect(summary(page)).toHaveText('3 matches in 2 files')
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})

test('results follow the workspace: a folder removed from it leaves them', async () => {
  const [app, cleanProject] = await makeProject()
  const other = join(app, '..', 'other')
  await mkdir(other)
  await writeFile(join(other, 'notes.txt'), 'needle\n')
  const [userData, cleanUserData] = await seedWorkspace([
    { path: app, kind: 'project' },
    { path: other, kind: 'folder' }
  ])
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('complementary', { name: 'Agents panel' })).toBeVisible()
        await page.keyboard.press('ControlOrMeta+Shift+KeyF')
        await page.keyboard.type('needle')
        await expect(summary(page)).toHaveText('4 matches in 3 files')

        await showView(page, 'Files')
        await item(page, 'other').click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Remove from Workspace' }).click()
        await expect(item(page, 'other')).toHaveCount(0)
        await page
          .getByRole('navigation', { name: 'Views' })
          .getByRole('button', { name: 'Find in Files' })
          .click()
        await expect(summary(page)).toHaveText('3 matches in 2 files')
        await expect(results(page).getByRole('group', { name: 'notes.txt' })).toHaveCount(0)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})

test('Replace in Files replaces a match, a file and every file, editing unsaved tabs in place', async () => {
  const [app, cleanProject] = await makeProject()
  const src = join(app, 'src')
  await writeFile(join(src, 'c.txt'), 'needle\r\nneedle\r\n')
  await writeFile(join(src, 'd.ts'), 'export const needle = 5\n')
  await writeFile(join(src, 'locked.ts'), 'needle\n')
  await chmod(join(src, 'locked.ts'), 0o444)
  const [userData, cleanUserData] = await seedWorkspace([{ path: app, kind: 'project' }])
  const disk = (name: string) => readFile(join(src, name), 'utf8')
  try {
    await withApp(
      async (electronApp, page) => {
        await expect(page.getByRole('complementary', { name: 'Agents panel' })).toBeVisible()
        // With nothing to search for yet, the key opens Replace with the search box taking the keys.
        await page.keyboard.press('ControlOrMeta+Shift+KeyH')
        await expect(searchText(page)).toBeFocused()
        await expect(
          panel(page).getByRole('button', { name: 'Replace', exact: true })
        ).toHaveAttribute('aria-expanded', 'true')
        await page.keyboard.type('needle')
        await expect(searchSummary(page)).toHaveText('7 matches in 5 files')
        await page.keyboard.press('ControlOrMeta+Shift+KeyH')
        const replaceText = panel(page).getByRole('textbox', { name: 'Replace text' })
        await expect(replaceText).toBeFocused()
        await page.keyboard.type('pin')
        await option(page, 'Preserve Case').click()

        // Enter on a row's focused button replaces, rather than opening the result.
        await results(page).getByRole('button', { name: 'Replace a.ts line 1' }).focus()
        await page.keyboard.press('Enter')
        await expect(replaceReport(page)).toHaveText('Replaced 1 occurrence in 1 file')
        expect(await disk('a.ts')).toBe('export const pin = 1\n')
        // A row's button replaces without opening the file.
        await expect(tab(page, 'a.ts')).toHaveCount(0)
        await expect(searchSummary(page)).toHaveText('6 matches in 4 files')

        // Each match keeps its case.
        await results(page).getByRole('button', { name: 'Replace All in b.ts' }).click()
        await expect(replaceReport(page)).toHaveText('Replaced 2 occurrences in 1 file')
        expect(await disk('b.ts')).toBe('// b\n\nexport const pin = 3\nexport const Pins = 4\n')
        await expect(searchSummary(page)).toHaveText('4 matches in 3 files')

        // A tab with unsaved changes gets the replacement in its text; its file waits for a save.
        await results(page)
          .getByRole('option', { name: /^d\.ts line 1:/ })
          .click()
        await expect(tab(page, 'd.ts')).toHaveAttribute('aria-selected', 'true')
        await typeAtEnd(page, '// mine')
        await expect(tab(page, 'd.ts, unsaved')).toBeVisible()

        // Across files, it asks first; a read-only file is left alone and said so.
        await panel(page).getByRole('button', { name: 'Replace All', exact: true }).click()
        const confirm = page.getByRole('alertdialog')
        await expect(confirm).toContainText('Replace 4 matches in 3 files?')
        await saveScreenshot(page, 'replace-in-files-confirm')
        await confirm.getByRole('button', { name: 'Replace All' }).click()
        await expect(replaceReport(page)).toHaveText(
          "Replaced 3 occurrences in 2 files; couldn't replace in 1 file:locked.ts: It is read-only."
        )
        expect(await disk('c.txt')).toBe('pin\r\npin\r\n')
        expect(await disk('locked.ts')).toBe('needle\n')
        expect(await disk('d.ts')).toBe('export const needle = 5\n')
        await expect(lines(page)).toContainText('export const pin = 5')
        await expect(tab(page, 'd.ts, unsaved')).toBeVisible()
        // What is left on disk: the unsaved tab's file and the read-only one.
        await expect(searchSummary(page)).toHaveText('2 matches in 2 files')
        await saveScreenshot(page, 'replace-in-files')
        // The replacement is its own undo step, apart from the typing before it.
        await lines(page).click()
        await page.keyboard.press('ControlOrMeta+Z')
        await expect(lines(page)).toContainText('export const needle = 5')
        await expect(lines(page)).toContainText('// mine')
        await page.keyboard.press('ControlOrMeta+Shift+Z')
        await expect(lines(page)).toContainText('export const pin = 5')
        // Quitting asks for the unsaved tab; Save writes the replacement with its own edits.
        const closed = electronApp.waitForEvent('close')
        await electronApp.evaluate(({ app: electron }) => electron.quit())
        await page
          .getByRole('alertdialog', { name: 'Save changes to d.ts before closing?' })
          .getByRole('button', { name: 'Save', exact: true })
          .click()
        await closed
        expect(await disk('d.ts')).toBe('export const pin = 5\n// mine')
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})
