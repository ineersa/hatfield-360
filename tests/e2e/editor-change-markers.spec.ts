import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { editor, lines, openFile, showView, tab, typeAtEnd } from './editor-page'
import { commitFixture, git } from './git-repository'
import { saveScreenshot, withApp } from './launch-app'

type Marker = 'added' | 'modified' | 'deleted'

/** The line numbers carrying `kind`'s change marker in the editor's gutter. */
const markedLines = (page: Page, kind: Marker) =>
  editor(page).locator(`.margin-view-overlays > div:has(.dirty-diff-${kind}) .line-numbers`)

const NOTES = ['one', 'two', 'three', 'four', 'five'].join('\n') + '\n'

test('change markers show uncommitted changes, follow typing and revert a block from its peek', async () => {
  const fixture = await commitFixture()
  try {
    await writeFile(join(fixture.repo, 'notes.txt'), NOTES)
    git(fixture.repo, 'add', 'notes.txt')
    git(fixture.repo, 'commit', '-q', '-m', 'Add notes')
    // two changed, four deleted, six added.
    await writeFile(join(fixture.repo, 'notes.txt'), 'one\nTWO\nthree\nfive\nsix\n')
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'app main', 'notes.txt')
        await expect(markedLines(page, 'modified')).toHaveText(['2'])
        await expect(markedLines(page, 'deleted')).toHaveText(['3'])
        await expect(markedLines(page, 'added')).toHaveText(['5'])

        // Unsaved typing moves the markers too.
        await typeAtEnd(page, 'seven\n')
        await expect(markedLines(page, 'added')).toHaveText(['5', '6'])
        await saveScreenshot(page, 'editor-change-markers')

        // The marker opens VS Code's peek with the previous version; Revert puts line 2 back.
        const marker = editor(page).locator('.dirty-diff-modified')
        const box = await marker.boundingBox()
        if (!box) throw new Error('No modified marker to click')
        // Quick diff takes a click only on the bar itself, at the gutter decoration's left edge.
        await page.mouse.click(box.x + 1, box.y + box.height / 2)
        await expect(page.locator('.peekview-widget')).toContainText('1 of 3 changes')
        await saveScreenshot(page, 'editor-change-markers-peek')
        // The peek sits in the editor's overlay, which Monaco hides from the accessibility tree.
        await page.locator('.peekview-widget [aria-label="Revert Change"]').click()
        await expect(lines(page)).toContainText('two')
        await expect(markedLines(page, 'modified')).toHaveCount(0)
        await page.keyboard.press('ControlOrMeta+S')
        // Saved before the app closes: closing with an unsaved file asks first, and the file is read after.
        await expect(tab(page, 'notes.txt')).toBeVisible()
        await expect(markedLines(page, 'added')).toHaveText(['5', '6'])
      },
      { userDataDir: fixture.userData, env: fixture.env }
    )
    expect(await readFile(join(fixture.repo, 'notes.txt'), 'utf8')).toBe(
      'one\ntwo\nthree\nfive\nsix\nseven\n'
    )
  } finally {
    await fixture.cleanup()
  }
})

test("change markers compare with the branch's base when set, switched live in Settings", async () => {
  const fixture = await commitFixture()
  try {
    await writeFile(join(fixture.repo, 'notes.txt'), NOTES)
    git(fixture.repo, 'add', 'notes.txt')
    git(fixture.repo, 'commit', '-q', '-m', 'Add notes')
    git(fixture.repo, 'push', '-q')
    // Line 1 changed on the branch, line 5 changed and not committed.
    git(fixture.repo, 'switch', '-q', '-c', 'feature')
    await writeFile(join(fixture.repo, 'notes.txt'), 'ONE\ntwo\nthree\nfour\nfive\n')
    git(fixture.repo, 'commit', '-q', '-am', 'Change line one')
    await writeFile(join(fixture.repo, 'notes.txt'), 'ONE\ntwo\nthree\nfour\nFIVE\n')
    await writeFile(
      join(fixture.userData, 'settings.json'),
      '{ "terminal.gpuAcceleration": false, "editor.changeMarkers": "branch" }'
    )
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'app feature', 'notes.txt')
        await expect(markedLines(page, 'modified')).toHaveText(['1', '5'])

        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        await page.getByText('Uncommitted changes (HEAD)', { exact: true }).click()
        await page.getByRole('button', { name: 'Close Settings' }).click()
        await expect(markedLines(page, 'modified')).toHaveText(['5'])
      },
      { userDataDir: fixture.userData, env: fixture.env }
    )
  } finally {
    await fixture.cleanup()
  }
})
