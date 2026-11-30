import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { changes, commitFixture, git, gitOutput, row, showGit } from './git-repository'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { writeFakeHunk } from './fake-hunk'

const include = (page: Page, path: string) =>
  changes(page).getByRole('checkbox', { name: `Include ${path}`, exact: true })
const selectToAdd = (page: Page, path: string) =>
  changes(page).getByRole('checkbox', { name: `Select ${path} to add`, exact: true })
const stashButton = (page: Page) => page.getByRole('button', { name: 'Stash Changes', exact: true })
const dialog = (page: Page) => page.getByRole('alertdialog')
const panelTab = (page: Page, name: 'Commit' | 'Stash') =>
  page.getByRole('tab', { name, exact: true })
const stashes = (page: Page) => page.getByRole('listbox', { name: 'Stashes' })
const stashOption = (page: Page, name: string) =>
  stashes(page).getByRole('option', { name, exact: true })
const stashedFiles = (page: Page) =>
  page.getByRole('region', { name: 'Stashed files' }).getByRole('listitem')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function repositoryMenu(page: Page, action: string): Promise<void> {
  await row(page, 'app').click({ button: 'right' })
  await page.getByRole('menuitem', { name: action }).click()
}

/** Stashes the checked files from the panel's header with `message`. */
async function stash(page: Page, message: string): Promise<void> {
  await stashButton(page).click()
  await dialog(page).getByRole('textbox', { name: 'Stash message' }).fill(message)
  await dialog(page).getByRole('button', { name: 'Stash', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
}

test('Stash Changes puts only the chosen files aside, and the Stash tab lists, pops, applies and drops them', async () => {
  const fixture = await commitFixture()
  const { repo } = fixture
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(repo, name), `${name} two\n`)
  await writeFile(join(repo, 'new.txt'), 'new\n')
  await writeFile(join(repo, 'loose.txt'), 'stays on disk\n')
  // The user's config can't make the stash's untracked file list twice.
  git(repo, 'config', 'stash.showIncludeUntracked', 'true')
  try {
    await withApp(
      async (_app, page) => {
        await showGit(page)
        // Nothing chosen: nothing to stash, and both ways in say so.
        await expect(stashButton(page)).toHaveAttribute('aria-disabled', 'true')
        await row(page, 'app').click({ button: 'right' })
        await expect(page.getByRole('menuitem', { name: /^Stash Changes…/ })).toHaveAttribute(
          'aria-disabled',
          'true'
        )
        await expect(page.getByRole('menuitem', { name: /^Stash Changes…/ })).toContainText(
          'Check the files to stash'
        )
        await page.keyboard.press('Escape')

        await include(page, 'a.txt').click()
        await include(page, 'b.txt').click()
        await page.getByRole('button', { name: 'Expand All' }).click()
        await selectToAdd(page, 'new.txt').click()
        await stashButton(page).click()
        await expect(dialog(page).getByRole('list', { name: 'Files to stash' })).toHaveText(
          /a\.txt.*b\.txt.*new\.txt/
        )
        await dialog(page).getByRole('textbox', { name: 'Stash message' }).fill('half done')
        await saveScreenshot(page, 'git-stash-dialog')
        await dialog(page).getByRole('button', { name: 'Stash', exact: true }).click()

        // The chosen files leave the changes; c.txt and the unchosen new file stay.
        await expect(row(page, 'a.txt')).toHaveCount(0)
        await expect(row(page, 'b.txt')).toHaveCount(0)
        await expect(row(page, 'c.txt')).toBeVisible()
        expect(existsSync(join(repo, 'new.txt'))).toBe(false)
        expect(await readFile(join(repo, 'loose.txt'), 'utf8')).toBe('stays on disk\n')
        expect(gitOutput(repo, 'stash', 'list', '--format=%gs')).toBe('On main: half done')

        // Show Stashes opens the Stash tab on it: its branch, age and files; Pop brings them back.
        await repositoryMenu(page, 'Show Stashes')
        await expect(panelTab(page, 'Stash')).toHaveAttribute('aria-selected', 'true')
        await expect(stashes(page).getByRole('option')).toHaveCount(1)
        await expect(stashOption(page, 'half done')).toHaveAttribute('aria-selected', 'true')
        await expect(stashOption(page, 'half done')).toHaveAccessibleDescription(
          /^main · (\d+[mhd] ago|yesterday)$/
        )
        await expect(stashedFiles(page)).toHaveText([
          /^a\.txt.*modified/,
          /^b\.txt.*modified/,
          /^new\.txt.*untracked/
        ])
        await saveScreenshot(page, 'git-stash-tab')
        await button(page, 'Pop').click()
        await expect(stashes(page)).toContainText('No stashes')
        await expect(page.getByRole('region', { name: 'Stashed files' })).toHaveCount(0)
        expect(await readFile(join(repo, 'new.txt'), 'utf8')).toBe('new\n')
        expect(gitOutput(repo, 'stash', 'list')).toBe('')
        await panelTab(page, 'Commit').click()
        await expect(row(page, 'a.txt')).toBeVisible()
        await expect(row(page, 'b.txt')).toBeVisible()

        // Apply brings it back and keeps it.
        await include(page, 'a.txt').click()
        await stash(page, 'only a')
        await expect(row(page, 'a.txt')).toHaveCount(0)
        await panelTab(page, 'Stash').click()
        await expect(stashOption(page, 'only a')).toHaveAttribute('aria-selected', 'true')
        await button(page, 'Apply').click()
        await panelTab(page, 'Commit').click()
        await expect(row(page, 'a.txt')).toBeVisible()
        expect(gitOutput(repo, 'stash', 'list', '--format=%gs')).toBe('On main: only a')

        // Drop asks first, then the list shows what is left.
        await panelTab(page, 'Stash').click()
        await button(page, 'Drop stash…').click()
        await expect(dialog(page)).toContainText('Drop “only a”?')
        await dialog(page).getByRole('button', { name: 'Drop', exact: true }).click()
        await expect(stashes(page)).toContainText('No stashes')
        expect(gitOutput(repo, 'stash', 'list')).toBe('')
        await expect(page.getByRole('alert')).toHaveCount(0)
      },
      { userDataDir: fixture.userData, env: fixture.env }
    )
  } finally {
    await fixture.cleanup()
  }
})

test('a conflicting pop shows git’s output, lists the conflict and keeps the stash', async () => {
  const fixture = await commitFixture()
  const { repo } = fixture
  await writeFile(join(repo, 'a.txt'), 'stashed\n')
  try {
    await withApp(
      async (_app, page) => {
        await showGit(page)
        await include(page, 'a.txt').click()
        await stash(page, 'mine')
        await expect(row(page, 'a.txt')).toHaveCount(0)
        // The same line changes in a commit meanwhile.
        await writeFile(join(repo, 'a.txt'), 'committed\n')
        git(repo, 'commit', '-q', '-am', 'Change a')

        await panelTab(page, 'Stash').click()
        await button(page, 'Pop').click()
        const failure = page.getByRole('alert').filter({ hasText: 'Pop failed in app' })
        await expect(failure).toContainText('CONFLICT')
        await expect(stashOption(page, 'mine')).toBeVisible()
        await panelTab(page, 'Commit').click()
        await expect(row(page, 'a.txt')).toHaveAccessibleDescription('conflicted')
        expect(gitOutput(repo, 'stash', 'list', '--format=%gs')).toBe('On main: mine')
      },
      { userDataDir: fixture.userData, env: fixture.env }
    )
  } finally {
    await fixture.cleanup()
  }
})

test("the Stash tab lists the chosen stash's files and View shows it in a hunk tab", async () => {
  const fixture = await commitFixture()
  const { repo } = fixture
  const [bin, cleanBin] = await makeTempDir('bin')
  const [home, cleanHome] = await makeTempDir('home')
  await writeFakeHunk(bin, 'echo "fake hunk $* in $PWD"\nread reply\n')
  await writeFile(join(repo, 'a.txt'), 'older\n')
  try {
    await withApp(
      async (_app, page) => {
        await showGit(page)
        await include(page, 'a.txt').click()
        await stash(page, 'older')
        await writeFile(join(repo, 'b.txt'), 'newer\n')
        await include(page, 'b.txt').click()
        await stash(page, 'newer')

        // The older stash is stash@{1} now: hunk is given that, not the newest.
        await panelTab(page, 'Stash').click()
        await expect(stashes(page).getByRole('option')).toHaveText([/^newer/, /^older/])
        await stashOption(page, 'older').click()
        await expect(stashedFiles(page)).toHaveText([/^a\.txt.*modified/])
        await button(page, 'View in hunk').click()
        const view = page.getByRole('tabpanel', { name: 'Stash · app · older' })
        await expect(view.locator('.xterm-rows')).toContainText(
          `fake hunk stash show stash@{1} in ${repo}`
        )

        // Popped, the stash can't be shown again: its tab closes, and the newer one is chosen.
        await stashOption(page, 'older').click()
        await button(page, 'Pop').click()
        await expect(page.getByRole('tab', { name: /^Stash · app · older/ })).toHaveCount(0)
        await expect(view).toHaveCount(0)
        await expect(stashOption(page, 'newer')).toHaveAttribute('aria-selected', 'true')
        await panelTab(page, 'Commit').click()
        await expect(row(page, 'a.txt')).toBeVisible()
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
