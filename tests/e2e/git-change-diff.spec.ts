import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmod, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { changes, commitFixture, row, showGit } from './git-repository'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'

const include = (page: Page, path: string) =>
  changes(page).getByRole('checkbox', { name: `Include ${path}`, exact: true })
const changeDiff = (page: Page, path: string) =>
  page.getByRole('region', { name: `Changes in ${path}` })
const sides = (page: Page, path: string) =>
  changeDiff(page, path).getByRole('group', { name: 'HEAD and Working tree' })

test('without hunk, choosing a changed file shows its diff in the Git view, and the keys stay in the list', async () => {
  const fixture = await commitFixture()
  const { repo } = fixture
  // No hunk on this PATH: the app looks it up there each time.
  const [bin, cleanBin] = await makeTempDir('bin')
  const [home, cleanHome] = await makeTempDir('home')
  await writeFile(join(repo, 'a.txt'), 'a.txt two\n')
  await rm(join(repo, 'b.txt'))
  await writeFile(join(repo, 'c.txt'), Buffer.from([0x50, 0x4e, 0x47, 0x00, 0x01]))
  try {
    await withApp(
      async (_app, page) => {
        await showGit(page)
        await row(page, 'a.txt').click()
        await expect(sides(page, 'a.txt')).toContainText('a.txt one')
        await expect(sides(page, 'a.txt')).toContainText('a.txt two')
        await expect(changeDiff(page, 'a.txt')).toContainText('hunk isn’t installed')
        await saveScreenshot(page, 'git-change-diff')
        // The list keeps the keys: Space checks the chosen file, Enter shows the next one's diff.
        await page.keyboard.press('Space')
        await expect(include(page, 'a.txt')).toBeChecked()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('Enter')
        await expect(sides(page, 'b.txt')).toContainText('b.txt one')
        await row(page, 'c.txt').click()
        await expect(changeDiff(page, 'c.txt')).toContainText('A binary file')

        await row(page, 'a.txt').click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Review Changes' }).click()
        await expect(sides(page, 'a.txt')).toContainText('a.txt two')
        // The diff follows the file as the panel reads it again, and closes once it has no changes.
        const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
        await writeFile(join(repo, 'a.txt'), 'a.txt three\n')
        await refresh.click()
        await expect(sides(page, 'a.txt')).toContainText('a.txt three')
        await writeFile(join(repo, 'a.txt'), 'a.txt one\n')
        await refresh.click()
        await expect(changeDiff(page, 'a.txt')).toHaveCount(0)
        await row(page, 'b.txt').click()
        // Installing hunk is a click away.
        await changeDiff(page, 'b.txt').getByRole('button', { name: 'Install hunk…' }).click()
        await expect(page.getByText("hunk isn't installed", { exact: true })).toBeVisible()
      },
      {
        userDataDir: fixture.userData,
        env: { ...fixture.env, PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: '/bin/bash' }
      }
    )
  } finally {
    await cleanHome()
    await cleanBin()
    await fixture.cleanup()
  }
})

/**
 * A hunk that loads the app's extension as hunk does and tells it it read a.txt and b.txt, printing
 * the file the extension shows. As `hunk session list` it names itself as the session; as
 * `hunk session navigate` it hands its arguments to the running one, which prints them.
 */
const fakeHunk = (bin: string) => `import { readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const pidFile = ${JSON.stringify(join(bin, 'session-pid'))}
const fifo = ${JSON.stringify(join(bin, 'navigate'))}
if (args[0] === 'session') {
  if (args[1] === 'list') {
    console.log(JSON.stringify({ sessions: [{ sessionId: 's1', pid: Number(readFileSync(pidFile, 'utf8')) }] }))
    process.exit(0)
  }
  if (args[1] === 'navigate') {
    writeFileSync(fifo, args.slice(2).join(' '))
    process.exit(0)
  }
  process.exit(1)
}
const handlers = {}
if (args[0] === '--extension') {
  const extension = await import(pathToFileURL(args[1]).href)
  extension.default({ registerCommand: () => undefined, on: (event, run) => (handlers[event] = run) })
  args.splice(0, 2)
}
writeFileSync(pidFile, String(process.pid))
console.log('fake hunk ' + args.join(' '))
handlers.changeset_loaded?.(
  { changeset: { files: [{ id: 'file-a', path: 'a.txt' }, { id: 'file-b', path: 'b.txt' }] } },
  { navigation: { selectFile: (id) => console.log('selected ' + id) } }
)
for (;;) console.log('navigate ' + (await readFile(fifo, 'utf8')))
`

test('with hunk, choosing a changed file shows it in the Review tab, opened for it or already open', async () => {
  const fixture = await commitFixture()
  const { repo } = fixture
  const [bin, cleanBin] = await makeTempDir('bin')
  const [home, cleanHome] = await makeTempDir('home')
  await writeFile(join(bin, 'fake-hunk.mjs'), fakeHunk(bin))
  await writeFile(join(bin, 'hunk'), `#!/bin/sh\nexec node "${join(bin, 'fake-hunk.mjs')}" "$@"\n`)
  await chmod(join(bin, 'hunk'), 0o755)
  execFileSync('mkfifo', [join(bin, 'navigate')])
  await writeFile(join(repo, 'a.txt'), 'a.txt two\n')
  await writeFile(join(repo, 'b.txt'), 'b.txt two\n')
  await writeFile(join(repo, 'new.txt'), 'new\n')
  try {
    await withApp(
      async (_app, page) => {
        await showGit(page)
        const review = page.getByRole('tabpanel', { name: 'Review · app' }).locator('.xterm-rows')
        // No Review tab yet: one opens, and hunk shows the file once it has read the changes.
        await row(page, 'b.txt').click()
        await expect(review).toContainText('fake hunk diff --watch --exclude-untracked HEAD')
        await expect(review).toContainText('selected file-b')
        await expect(page.getByRole('tab', { name: 'Review · app' })).toHaveAttribute(
          'aria-selected',
          'true'
        )
        // hunk didn't take the keys from the list.
        await page.keyboard.press('Space')
        await expect(include(page, 'b.txt')).toBeChecked()

        // The open Review tab moves to the file.
        await row(page, 'a.txt').click()
        await expect(review).toContainText('navigate s1 --file a.txt --hunk 1')
        await saveScreenshot(page, 'git-change-in-hunk')

        // hunk's review leaves untracked files out: the Git view's own diff shows one.
        await row(page, 'Unversioned Files').click()
        await row(page, 'new.txt').click()
        await expect(sides(page, 'new.txt')).toContainText('new')
        await expect(changeDiff(page, 'new.txt')).not.toContainText('hunk isn’t installed')
        await changeDiff(page, 'new.txt').getByRole('button', { name: 'Close' }).click()
        await expect(review).toBeVisible()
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
