import { expect, test, type Page } from '@playwright/test'
import { accessSync, constants } from 'node:fs'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { settingsWritten } from './settings-file'

const viewButton = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name, exact: true })
const sidePanel = (page: Page, view: string) =>
  page.getByRole('complementary', { name: `${view} panel` })
const resizeHandle = (page: Page, view: string) =>
  page.getByRole('separator', { name: `Resize ${view} panel` })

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

test('the GitHub view opens beside the others, keeps an older layout, and without gh says how to set it up', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [home, cleanHome] = await makeTempDir('home')
  // git, sh and the login shell, nothing else: no gh, wherever the system keeps one.
  const [bin, cleanBin] = await makeTempDir('bin')
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  // A layout saved before the GitHub view existed.
  await writeFile(
    join(userData, 'window-state.json'),
    JSON.stringify({
      version: 1,
      layout: {
        activeView: 'git',
        panels: {
          agents: { width: 300, collapsed: false },
          files: { width: 420, collapsed: false },
          search: { width: 300, collapsed: true },
          git: { width: 360, collapsed: false }
        },
        notificationsWidth: 380,
        chatWidth: 440,
        commitMessageHeight: 80
      }
    })
  )
  try {
    await withApp(
      async (_app, page) => {
        await expect(viewButton(page, 'Git')).toHaveAttribute('aria-pressed', 'true')
        await expect(resizeHandle(page, 'Git')).toHaveAttribute('aria-valuenow', '360')

        await viewButton(page, 'GitHub').click()
        await expect(viewButton(page, 'GitHub')).toHaveAttribute('aria-pressed', 'true')
        await expect(
          sidePanel(page, 'GitHub').getByRole('heading', { name: 'GitHub', exact: true })
        ).toBeVisible()
        await expect(resizeHandle(page, 'GitHub')).toHaveAttribute('aria-valuenow', '300')
        const main = page.getByRole('main', { name: 'GitHub' })
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toBeVisible()
        // Your pull requests are account-wide: the queue shows with no workspace folders too.
        await expect(main).toContainText(
          'Attention lists your pull requests and incoming issues through the GitHub CLI, gh, on your shell’s PATH.'
        )
        await expect(main).toContainText('gh auth login')
        await expect(main).not.toContainText('has no folders yet')
        // Everything is in scope, and without an account there is nothing to count.
        const all = sidePanel(page, 'GitHub').getByRole('button', { name: 'All tracked' })
        await expect(all).toHaveAttribute('aria-pressed', 'true')
        await expect(all).not.toHaveAttribute('aria-description')
        // Pull requests and incoming issues show together, or either alone.
        const show = main.getByRole('group', { name: 'Show' })
        await expect(show.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await show.getByRole('button', { name: 'Issues', exact: true }).click()
        await expect(show.getByRole('button', { name: 'Issues', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await expect(show.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
          'aria-pressed',
          'false'
        )
        // Dependabot alerts are a view of their own, read for no account while gh is missing.
        const security = show.getByRole('button', { name: 'Security', exact: true })
        const queueSearch = main.getByRole('searchbox', { name: 'Find a pull request or issue' })
        const securitySearch = main.getByRole('searchbox', { name: 'Find a Dependabot alert' })
        await queueSearch.fill('queue words')
        // Up and Down are the search's own: they move its caret, never to the queue's rows.
        await expect(queueSearch).toHaveJSProperty('selectionStart', 11)
        await queueSearch.press('ArrowUp')
        await expect(queueSearch).toHaveJSProperty('selectionStart', 0)
        await queueSearch.press('ArrowDown')
        await expect(queueSearch).toHaveJSProperty('selectionStart', 11)
        await security.click()
        await expect(security).toHaveAttribute('aria-pressed', 'true')
        await expect(show.getByRole('button', { name: 'Issues', exact: true })).toHaveAttribute(
          'aria-pressed',
          'false'
        )
        // Security's search is its own: the queue's isn't carried in, nor Security's out.
        await expect(securitySearch).toHaveValue('')
        await securitySearch.fill('security words')
        await expect(main.getByRole('button', { name: 'Brief me' })).toHaveCount(0)
        await expect(main.getByRole('region', { name: 'Dependabot' })).toHaveCount(0)
        await expect(main).toContainText('gh auth login')
        expect(await page.evaluate<unknown>('window.desktop.readDependabot()')).toEqual({
          status: 'no-gh'
        })
        expect(await page.evaluate<unknown>('window.desktop.refreshDependabot()')).toEqual({
          status: 'no-gh'
        })
        // Main snoozes only alerts it read for an account gh confirms, and checks what it is sent.
        expect(
          await page.evaluate<unknown>(
            "window.desktop.snoozeDependabot({ account: { host: 'github.com', login: 'ada' }, repository: 'ada/tool', action: 'snooze', alerts: [{ number: 1, advisory: 'GHSA-aaaa-bbbb-cccc', severity: 'high' }] })"
          )
        ).toEqual({ status: 'unavailable' })
        await expect(
          page.evaluate<unknown>(
            "window.desktop.snoozeDependabot({ account: { host: 'example.com', login: 'ada' }, repository: 'ada/tool', action: 'snooze', alerts: [] })"
          )
        ).rejects.toThrow('The alerts couldn’t be snoozed.')
        await saveScreenshot(page, 'github-attention-security-no-gh')
        await show.getByRole('button', { name: 'Issues', exact: true }).click()
        await expect(security).toHaveAttribute('aria-pressed', 'false')
        await expect(queueSearch).toHaveValue('queue words')
        await security.click()
        await expect(securitySearch).toHaveValue('')
        // Nor does it outlive leaving the GitHub view, or Attention for Repositories.
        await securitySearch.fill('security words')
        await viewButton(page, 'Git').click()
        await viewButton(page, 'GitHub').click()
        await expect(security).toHaveAttribute('aria-pressed', 'true')
        await expect(securitySearch).toHaveValue('')
        await securitySearch.fill('security words')
        const destinationList = sidePanel(page, 'GitHub').getByRole('list', {
          name: 'GitHub destinations'
        })
        await destinationList.getByRole('button', { name: 'Repositories' }).click()
        await destinationList.getByRole('button', { name: 'Attention' }).click()
        await expect(security).toHaveAttribute('aria-pressed', 'true')
        await expect(securitySearch).toHaveValue('')
        await show.getByRole('button', { name: 'Issues', exact: true }).click()
        await expect(queueSearch).toHaveValue('queue words')

        // Sources are per account: with none signed in there is nothing to manage.
        await expect(
          sidePanel(page, 'GitHub').getByRole('button', { name: 'Manage sources…' })
        ).toHaveCount(0)
        await saveScreenshot(page, 'github-attention-no-gh')

        // Repositories is the view's other destination: same scope, Attention's filter kept.
        const panel = sidePanel(page, 'GitHub')
        await panel.getByRole('button', { name: 'Current workspace' }).click()
        const destinations = panel.getByRole('list', { name: 'GitHub destinations' })
        await destinations.getByRole('button', { name: 'Repositories' }).click()
        await expect(destinations.getByRole('button', { name: 'Repositories' })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await expect(main.getByRole('heading', { name: 'Repositories', level: 1 })).toBeVisible()
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toHaveCount(0)
        await expect(main).toContainText('Repositories reads through the GitHub CLI, gh')
        await expect(main).toContainText('Current workspace')
        // Without an account nothing is judged: no row, no failure count.
        await expect(
          main.getByRole('region', { name: 'Repository health' }).getByRole('listitem')
        ).toHaveCount(0)
        await expect(
          destinations.getByRole('button', { name: 'Repositories' })
        ).not.toHaveAttribute('aria-description')
        await saveScreenshot(page, 'github-repositories-no-gh')
        await destinations.getByRole('button', { name: 'Attention' }).click()
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toBeVisible()
        await expect(panel.getByRole('button', { name: 'Current workspace' })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await expect(show.getByRole('button', { name: 'Issues', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true'
        )

        // The panel collapses on its own; the queue stays.
        await viewButton(page, 'GitHub').click()
        await expect(sidePanel(page, 'GitHub')).toHaveCount(0)
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toBeVisible()
        await viewButton(page, 'Git').click()
        await expect(resizeHandle(page, 'Git')).toHaveAttribute('aria-valuenow', '360')
        await viewButton(page, 'Files').click()
        await expect(resizeHandle(page, 'Files')).toHaveAttribute('aria-valuenow', '420')
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home, SHELL: join(bin, 'bash') } }
    )
    const saved: unknown = JSON.parse(await readFile(join(userData, 'window-state.json'), 'utf8'))
    expect(saved).toMatchObject({
      layout: {
        activeView: 'files',
        panels: {
          files: { width: 420, collapsed: false },
          search: { width: 300, collapsed: true },
          git: { width: 360, collapsed: false },
          github: { width: 300, collapsed: true }
        }
      }
    })
  } finally {
    await cleanBin()
    await cleanHome()
    await cleanUserData()
  }
})

test('Brief me refuses, before reading GitHub, a selected agent that is off or can’t be kept to the items shown, and a preview it never made', async () => {
  const [home, cleanHome] = await makeTempDir('home')
  // git, sh and the login shell, nothing else: no gh and no agent, so nothing can be read or sent.
  const [bin, cleanBin] = await makeTempDir('bin')
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  try {
    await withApp(
      async (_app, page) => {
        const preview = (): Promise<unknown> =>
          page.evaluate<unknown>(
            "window.desktop.previewAttentionBrief({ scope: { kind: 'all' }, filter: 'all', query: '', basis: '' })"
          )

        // Only the selected agent counts: with Claude Code off, Hatfield with arguments goes on to
        // GitHub (which, without gh, has nothing to brief); no agent starts for a preview.
        await settingsWritten(page, 'agents.claude.enabled', false)
        await settingsWritten(page, 'chat.provider', 'hatfield')
        await settingsWritten(page, 'agents.hatfield', {
          executable: 'hatfield',
          args: ['--synthetic-flag'],
          env: {}
        })
        expect(await preview()).toEqual({
          status: 'unavailable',
          message: 'gh isn’t signed in, so there is nothing to brief.'
        })
        await settingsWritten(page, 'agents.hatfield.enabled', false)
        expect(await preview()).toEqual({
          status: 'unavailable',
          message: expect.stringMatching(/^Hatfield is turned off in Settings/)
        })

        await settingsWritten(page, 'chat.provider', 'claude')
        expect(await preview()).toEqual({
          status: 'unavailable',
          message: expect.stringMatching(/^Claude Code is turned off in Settings/)
        })
        // Hatfield stays off: with Claude Code on, only Claude Code's own profile counts.
        await settingsWritten(page, 'agents.claude.enabled', true)
        await settingsWritten(page, 'agents.claude', {
          executable: 'claude',
          args: ['--add-dir', '/'],
          env: {}
        })
        expect(await preview()).toEqual({
          status: 'unavailable',
          message: expect.stringMatching(
            /^Brief me runs Claude Code only from a launch profile without arguments/
          )
        })

        // An agent it can run on: only now is gh asked, and without it there is nothing to brief.
        await settingsWritten(page, 'agents.claude', { executable: 'claude', args: [], env: {} })
        expect(await preview()).toEqual({
          status: 'unavailable',
          message: 'gh isn’t signed in, so there is nothing to brief.'
        })

        expect(
          await page.evaluate<unknown>(
            "window.desktop.runAttentionBrief('a preview this window was never shown')"
          )
        ).toEqual({ status: 'changed' })
        // A window must name the queue it shows: main previews no other.
        await expect(
          page.evaluate<unknown>(
            "window.desktop.previewAttentionBrief({ scope: { kind: 'all' }, filter: 'all', query: '' })"
          )
        ).rejects.toThrow('The brief couldn’t be prepared.')
      },
      { env: { PATH: bin, HOME: home, SHELL: join(bin, 'bash') } }
    )
  } finally {
    await cleanBin()
    await cleanHome()
  }
})
