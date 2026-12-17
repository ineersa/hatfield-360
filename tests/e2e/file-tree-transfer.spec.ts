import { expect, test, type Page } from '@playwright/test'
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tab, typeAtEnd } from './editor-page'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const tree = (page: Page) => page.getByRole('tree', { name: 'Files' })
const item = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true })
const toast = (page: Page, title: string) =>
  page.getByRole('region', { name: 'Notification toasts' }).getByRole('alert', { name: title })
/** The menu's Copy, not Copy Path or Copy Reference. */
const copyItem = (page: Page) => page.getByRole('menuitem', { name: /^Copy (Ctrl\+C|⌘C)$/ })
const listed = async (folder: string) => (await readdir(folder)).toSorted()

/** The row of a real file, dropped from outside the app onto `row`: a file input's File has its disk path. */
async function dropFromOutside(page: Page, file: string, row: ReturnType<typeof item>) {
  // Page code as a string: the E2E project has no DOM types.
  await page.evaluate(`(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'outside-file'
    input.hidden = true
    document.body.append(input)
  })()`)
  await page.locator('#outside-file').setInputFiles(file)
  const dataTransfer = await page.evaluateHandle(`(() => {
    const transfer = new DataTransfer()
    for (const each of document.querySelector('#outside-file').files) transfer.items.add(each)
    return transfer
  })()`)
  for (const type of ['dragenter', 'dragover', 'drop'])
    await row.dispatchEvent(type, { dataTransfer })
}

test('entries move and copy by dragging, Cut, Copy and Paste, and drops from outside the app', async () => {
  const [projects, cleanProjects] = await makeTempDir('projects')
  const root = join(await realpath(projects), 'notes')
  const drafts = join(root, 'drafts')
  const archive = join(root, 'archive')
  await mkdir(drafts, { recursive: true })
  await mkdir(archive)
  for (const name of ['a.md', 'b.md', 'c.md', 'd.md']) await writeFile(join(root, name), name)
  await writeFile(join(drafts, 'd.md'), 'older d')
  const outside = join(await realpath(projects), 'outside.txt')
  await writeFile(outside, 'from the file manager')
  const [userData, cleanUserData] = await seedWorkspace([{ path: root, kind: 'folder' }])
  try {
    await withApp(
      async (_app, page) => {
        await page
          .getByRole('navigation', { name: 'Views' })
          .getByRole('button', { name: 'Files', exact: true })
          .click()
        await item(page, 'notes').click()

        // A drag onto a folder moves the entry there, which is then selected.
        await item(page, 'a.md').dragTo(item(page, 'drafts'))
        // The drag's mousedown selects the root's a.md: wait for the moved row inside drafts.
        const moved = tree(page).getByRole('treeitem', { name: 'a.md', exact: true, level: 3 })
        await expect(moved).toHaveAttribute('aria-selected', 'true')
        await expect(moved).toBeFocused()
        await page.keyboard.press('ControlOrMeta+KeyX')
        await expect(moved).toHaveAccessibleDescription('Cut')
        await expect(tree(page).locator('[aria-level="2"][aria-label="a.md"]')).toHaveCount(0)
        expect(await listed(drafts)).toEqual(['a.md', 'd.md'])
        expect(await listed(root)).toEqual(['archive', 'b.md', 'c.md', 'd.md', 'drafts'])

        // With Ctrl (Option on macOS) held, it copies.
        await page.keyboard.down(process.platform === 'darwin' ? 'Alt' : 'Control')
        await item(page, 'b.md').dragTo(item(page, 'archive'))
        await page.keyboard.up(process.platform === 'darwin' ? 'Alt' : 'Control')
        await expect(item(page, 'b.md')).toHaveCount(2)
        expect(await readFile(join(archive, 'b.md'), 'utf8')).toBe('b.md')
        expect(await readFile(join(root, 'b.md'), 'utf8')).toBe('b.md')

        // Copy and Paste in the entry's own folder makes a copy under the next free name.
        await item(page, 'c.md').click({ button: 'right' })
        await expect(copyItem(page)).toBeVisible()
        await saveScreenshot(page, 'file-tree-transfer-menu')
        await copyItem(page).click()
        await item(page, 'c.md').click({ button: 'right' })
        await page.getByRole('menuitem', { name: /^Paste/ }).click()
        const pasted = item(page, 'c (1).md')
        await expect(pasted).toHaveAttribute('aria-selected', 'true')
        await expect(pasted).toBeFocused()
        await page.keyboard.press('ControlOrMeta+KeyX')
        await expect(pasted).toHaveAccessibleDescription('Cut')
        expect(await readFile(join(root, 'c (1).md'), 'utf8')).toBe('c.md')

        // A move onto a taken name says why and keeps both files.
        const source = tree(page).getByRole('treeitem', { name: 'd.md', exact: true, level: 2 })
        await source.click()
        await expect(source).toBeFocused()
        await page.keyboard.press('ControlOrMeta+KeyX')
        await expect(source).toHaveAccessibleDescription('Cut')
        await item(page, 'drafts').click()
        await page.keyboard.press('ControlOrMeta+KeyV')
        await expect(toast(page, "Couldn't move an entry")).toContainText(
          'd.md: d.md already exists'
        )
        expect(await readFile(join(root, 'd.md'), 'utf8')).toBe('d.md')
        expect(await readFile(join(drafts, 'd.md'), 'utf8')).toBe('older d')

        // Several selected entries cut together are pasted together.
        await item(page, 'c.md').click()
        await pasted.click({ modifiers: ['ControlOrMeta'] })
        await page.keyboard.press('ControlOrMeta+KeyX')
        await item(page, 'archive').click()
        await page.keyboard.press('ControlOrMeta+KeyV')
        // The first pasted entry is selected in archive once the whole paste is done.
        await expect(
          tree(page).locator('[aria-level="3"][aria-label="c.md"][aria-selected="true"]')
        ).toBeVisible()
        expect(await listed(archive)).toEqual(['b.md', 'c (1).md', 'c.md'])
        expect(await listed(root)).toEqual(['archive', 'b.md', 'd.md', 'drafts'])
        await expect(tree(page).locator('[aria-level="2"][aria-label="c.md"]')).toHaveCount(0)

        // A file dropped from outside the app is copied into the folder it lands on.
        await dropFromOutside(page, outside, item(page, 'drafts'))
        await expect(item(page, 'outside.txt')).toHaveAttribute('aria-selected', 'true')
        expect(await readFile(join(drafts, 'outside.txt'), 'utf8')).toBe('from the file manager')
        expect(await readFile(outside, 'utf8')).toBe('from the file manager')
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProjects()
  }
})

test("an open file's unsaved changes survive a paste into its own folder and a move into a dependency folder", async () => {
  const [projects, cleanProjects] = await makeTempDir('projects')
  const root = join(await realpath(projects), 'notes')
  const vendor = join(root, 'vendor')
  await mkdir(vendor, { recursive: true })
  await writeFile(join(root, 'a.md'), 'saved')
  const [userData, cleanUserData] = await seedWorkspace([{ path: root, kind: 'folder' }])
  try {
    await withApp(
      async (_app, page) => {
        await page
          .getByRole('navigation', { name: 'Views' })
          .getByRole('button', { name: 'Files', exact: true })
          .click()
        await item(page, 'notes').click()
        await item(page, 'a.md').dblclick()
        await typeAtEnd(page, ' draft')
        await expect(tab(page, 'a.md, unsaved')).toBeVisible()

        // Cut and Paste into the folder it is in leaves the file, and its tab, where they were.
        await item(page, 'a.md').click()
        await page.keyboard.press('ControlOrMeta+KeyX')
        await item(page, 'notes').click()
        await page.keyboard.press('ControlOrMeta+KeyV')
        await expect(item(page, 'a.md')).toHaveAttribute('aria-selected', 'true')
        await expect(tab(page, 'a.md, unsaved')).toBeVisible()
        expect(await listed(root)).toEqual(['a.md', 'vendor'])

        // Moved into a dependency folder, the tab can't save there: closing with Save keeps it.
        await item(page, 'a.md').dragTo(item(page, 'vendor'))
        // The root's row leaves once the move is on disk and the tree has read it again.
        await expect(tree(page).locator('[aria-level="2"][aria-label="a.md"]')).toHaveCount(0)
        expect(await listed(vendor)).toEqual(['a.md'])
        await expect(tab(page, 'a.md, unsaved')).toBeVisible()
        await page.getByRole('button', { name: 'Close a.md' }).click()
        const dialog = page.getByRole('alertdialog', { name: 'Save changes to a.md?' })
        await dialog.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(toast(page, "Couldn't save a.md")).toBeVisible()
        await expect(tab(page, 'a.md, unsaved')).toBeVisible()
        expect(await readFile(join(vendor, 'a.md'), 'utf8')).toBe('saved')
        await page.getByRole('button', { name: 'Close a.md' }).click()
        await dialog.getByRole('button', { name: "Don't Save" }).click()
        await expect(tab(page, 'a.md')).toHaveCount(0)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanProjects()
  }
})
