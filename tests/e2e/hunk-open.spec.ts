import { expect, test, type Page } from '@playwright/test'
import { chmod, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tab } from './editor-page'
import { commitFixture, git, showGit } from './git-repository'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'

/**
 * A hunk that loads the app's extension as hunk does and, for each line typed into it
 * (`<path> <side> <line> [forge]`), runs the extension's command with that selection: the file's
 * diff against HEAD and the line under hunk's marker. `forge` sends a wrong token.
 */
const FAKE_HUNK = `import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const commands = []
if (args[0] === '--extension') {
  const extension = await import(pathToFileURL(args[1]).href)
  extension.default({ registerCommand: (command, run) => commands.push({ ...command, run }) })
  args.splice(0, 2)
}
console.log('fake hunk ' + args.join(' ') + ': ' + commands.map((each) => each.key + ' ' + each.title))
const token = process.env.HATFIELD_HUNK_TOKEN
for await (const typed of createInterface({ input: process.stdin })) {
  const [path, side, line, forge] = typed.trim().split(' ')
  process.env.HATFIELD_HUNK_TOKEN = forge ? 'f'.repeat(64) : token
  const patch = spawnSync('git', ['diff', 'HEAD', '--', path], { encoding: 'utf8' }).stdout
  await commands[0].run({
    selection: { file: { path, patch }, hunkIndex: 0, currentLine: { side, line: Number(line) } },
    notify: (message, type) => console.log('notice ' + type + ': ' + message)
  })
  console.log('done ' + typed.trim())
}
`

const caret = (page: Page) => page.getByRole('status', { name: 'Caret position' })

test('o in a hunk tab opens the line under its marker in the editor, a deleted line where it was', async () => {
  const fixture = await commitFixture()
  const { repo } = fixture
  const [bin, cleanBin] = await makeTempDir('bin')
  const [home, cleanHome] = await makeTempDir('home')
  await writeFile(join(bin, 'fake-hunk.mjs'), FAKE_HUNK)
  await writeFile(join(bin, 'hunk'), `#!/bin/sh\nexec node "${join(bin, 'fake-hunk.mjs')}" "$@"\n`)
  await chmod(join(bin, 'hunk'), 0o755)
  await writeFile(join(repo, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\n')
  git(repo, 'add', 'notes.txt')
  git(repo, 'commit', '-q', '-m', 'Add notes')
  // four goes: five, its old line 5, is line 4 now; six is new at 5.
  await writeFile(join(repo, 'notes.txt'), 'one\nTWO\nthree\nfive\nsix\n')
  await writeFile(join(dirname(repo), 'outside.txt'), 'not the repository’s\n')
  try {
    await withApp(
      async (_app, page) => {
        await showGit(page)
        await page.getByRole('button', { name: 'Review app' }).click()
        const panel = page.getByRole('tabpanel', { name: 'Review · app' })
        const review = panel.locator('.xterm-rows')
        await expect(review).toContainText(
          'fake hunk diff --watch --exclude-untracked HEAD: o Open in Hatfield'
        )
        const choose = async (selection: string): Promise<void> => {
          await showGit(page)
          await panel.locator('.xterm-screen').click()
          await page.keyboard.type(selection)
          await page.keyboard.press('Enter')
        }

        await choose('notes.txt new 5')
        await expect(tab(page, 'notes.txt')).toHaveAttribute('aria-selected', 'true')
        await expect(caret(page)).toHaveText('5:1')
        await saveScreenshot(page, 'hunk-open-in-editor')

        await choose('notes.txt old 4')
        await expect(caret(page)).toHaveText('4:1')

        // What can't open is said in hunk, and the editor stays where it was.
        await choose('missing.txt new 1')
        await expect(review).toContainText('notice error: missing.txt isn’t in the working tree.')
        await choose('../outside.txt new 1')
        await expect(review).toContainText(
          'notice error: ../outside.txt is outside the repository.'
        )
        await choose('notes.txt new 1 forge')
        await expect(review).toContainText(
          'notice error: This hunk isn’t one of Hatfield 360’s tabs.'
        )
        await expect(review).toContainText('done notes.txt new 1 forge')
        await page
          .getByRole('navigation', { name: 'Views' })
          .getByRole('button', { name: 'Files', exact: true })
          .click()
        await expect(caret(page)).toHaveText('4:1')
      },
      {
        userDataDir: fixture.userData,
        env: {
          ...fixture.env,
          PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
          HOME: home,
          SHELL: '/bin/bash'
        }
      }
    )
  } finally {
    await cleanHome()
    await cleanBin()
    await fixture.cleanup()
  }
})
