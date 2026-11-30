import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { editor, lines, openFile, showView, tab } from './editor-page'
import { commitFixture, git, gitOutput } from './git-repository'
import { saveScreenshot, withApp } from './launch-app'

// Monaco draws the spaces of text it injects as no-break spaces.
const note = (page: Parameters<typeof editor>[0]) => editor(page).locator('.git-blame-note')

test("git blame shows the caret's line's commit at its end, follows the caret and toggles with its key", async () => {
  const fixture = await commitFixture()
  try {
    await writeFile(join(fixture.repo, 'notes.txt'), 'one\ntwo\nthree\n')
    git(fixture.repo, 'add', 'notes.txt')
    git(fixture.repo, 'commit', '-q', '--author=Ada <ada@example.com>', '-m', 'Add notes')
    await writeFile(join(fixture.repo, 'notes.txt'), 'one\nTWO\nthree\n')
    git(
      fixture.repo,
      'commit',
      '-q',
      '-a',
      '--author=Grace <grace@example.com>',
      '-m',
      'Shout the second line\n\nIt was too quiet.'
    )
    const shout = gitOutput(fixture.repo, 'rev-parse', '--short=8', 'HEAD')
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'app main', 'notes.txt')
        await lines(page).click()
        await page.keyboard.press('ControlOrMeta+Home')
        await expect(note(page)).toHaveCount(0)

        await page.keyboard.press('Control+Backquote')
        await expect(note(page)).toHaveText(/^Add\snotes,\sAda\s\(.+\)$/)
        // The caret's line only: the note moves with it.
        await page.keyboard.press('ArrowDown')
        await expect(note(page)).toHaveText(/^Shout\sthe\ssecond\sline,\sGrace\s\(.+\)$/)
        await expect(note(page)).toHaveCount(1)
        await saveScreenshot(page, 'editor-git-blame')

        // Its card has the whole message and the short hash.
        await note(page).hover()
        const card = page.locator('.monaco-hover:not(.hidden)')
        await expect(card).toContainText('It was too quiet.')
        await expect(card).toContainText(shout)
        await saveScreenshot(page, 'editor-git-blame-card')

        // An unsaved edit is the user's own, not the last commit's.
        await page.keyboard.press('End')
        await page.keyboard.type('!')
        await expect(note(page)).toHaveCount(0)
        await page.keyboard.press('ArrowUp')
        await expect(note(page)).toHaveText(/^Add\snotes,\sAda/)
        await page.keyboard.press('ArrowDown')
        await expect(note(page)).toHaveText(/^You\s\(Uncommitted\schanges\)$/)

        // Saved, the edit is still not committed.
        await page.keyboard.press('ControlOrMeta+S')
        await expect(tab(page, 'notes.txt')).toBeVisible()
        // The key turns it off again, and the choice is kept in settings.json.
        await page.keyboard.press('Control+Backquote')
        await expect(note(page)).toHaveCount(0)
        await page.keyboard.press('Control+Backquote')
        await expect(note(page)).toHaveText(/^You\s\(Uncommitted\schanges\)$/)
        // Main writes settings one at a time: once this write is answered, the key's three are on disk.
        await page.evaluate(() =>
          Reflect.apply(globalThis.desktop.updateSetting, undefined, [
            'terminal.gpuAcceleration',
            false
          ])
        )
        expect(
          JSON.parse(await readFile(join(fixture.userData, 'settings.json'), 'utf8'))
        ).toMatchObject({ 'editor.gitBlame': true })

        // The command palette (Find Action) has it too.
        await page.keyboard.press('ControlOrMeta+Shift+A')
        // Typed into the editor instead, the edit alone would hide the note.
        const palette = page.locator('.quick-input-widget')
        await expect(palette).toBeVisible()
        await page.keyboard.type('Toggle Git Blame')
        await expect(palette.getByRole('option', { name: /Toggle Git Blame/ })).toBeVisible()
        await page.keyboard.press('Enter')
        await expect(palette).toBeHidden()
        await expect(note(page)).toHaveCount(0)
      },
      { userDataDir: fixture.userData, env: fixture.env }
    )
  } finally {
    await fixture.cleanup()
  }
})
