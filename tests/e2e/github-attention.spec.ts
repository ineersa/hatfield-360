import { expect, test, type Page } from '@playwright/test'
import { accessSync, constants } from 'node:fs'
import { access, readFile, symlink, writeFile } from 'node:fs/promises'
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
  // A login shell, as macOS starts, puts the system's own folders on the PATH first.
  await writeFile(join(home, '.bash_profile'), `PATH='${bin}'\n`)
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
        // Nothing is ignored, hidden or restored for an account gh doesn't confirm, nor for a
        // request shaped like a credential; and nothing is written.
        expect(
          await page.evaluate<unknown>(
            "window.desktop.changeVisibility({ account: { host: 'github.com', login: 'ada' }, change: 'restore', id: 'PR_kwDOAAbc' })"
          )
        ).toEqual({ status: 'unavailable' })
        await expect(
          page.evaluate<unknown>(
            "window.desktop.changeVisibility({ account: { host: 'github.com', login: 'ada' }, change: 'hide', repository: 'ada/tool', id: 'ghp_' + 'a'.repeat(36) })"
          )
        ).rejects.toThrow('Attention couldn’t be changed.')
        await expect(access(join(userData, 'github-attention-visibility.json'))).rejects.toThrow()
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

        // Issues are others' on tracked repositories, or the user's own anywhere: each exposes its
        // scope and coverage on demand (and as an accessible description), with a search of its
        // own, and the user's own are never briefed.
        const issues = main.getByRole('group', { name: 'Issues' })
        const incoming = issues.getByRole('button', { name: /^Incoming/ })
        const createdByMe = issues.getByRole('button', { name: 'Created by me' })
        await expect(incoming).toHaveAttribute('aria-pressed', 'true')
        await expect(issues).toHaveAccessibleDescription(
          /^Opened by others in repositories you track/
        )
        const aboutIncoming = main.getByRole('button', { name: 'About Incoming issues' })
        await aboutIncoming.click()
        await expect(
          page.getByRole('dialog').getByText(/the newest 20 open issues of each/)
        ).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(aboutIncoming).toBeFocused()
        await createdByMe.click()
        await expect(createdByMe).toHaveAttribute('aria-pressed', 'true')
        await expect(issues).toHaveAccessibleDescription(
          /^Issues you opened in any repository .* pull requests aren’t listed\. All repositories\./
        )
        const aboutAuthored = main.getByRole('button', { name: 'About Created by me' })
        await aboutAuthored.click()
        await expect(
          page
            .getByRole('dialog')
            .getByText(/Read from GitHub when shown and kept only while it shows/)
        ).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(aboutAuthored).toBeFocused()
        const issueState = main.getByRole('group', { name: 'Issue state' })
        await expect(issueState.getByRole('button', { name: 'Open' })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        const hideTasks = main.getByRole('button', { name: 'Hide workflow tasks' })
        await expect(hideTasks).toHaveAttribute('aria-pressed', 'true')
        // Toggling off survives Open/Closed changes within Created by me, and resets on re-entry.
        await hideTasks.click()
        await expect(hideTasks).toHaveAttribute('aria-pressed', 'false')
        await issueState.getByRole('button', { name: 'Closed' }).click()
        await expect(hideTasks).toHaveAttribute('aria-pressed', 'false')
        await issueState.getByRole('button', { name: 'Open' }).click()
        await expect(hideTasks).toHaveAttribute('aria-pressed', 'false')
        await expect(main.getByRole('button', { name: 'Brief me' })).toHaveCount(0)
        const ownSearch = main.getByRole('searchbox', { name: 'Find one of your issues' })
        await expect(ownSearch).toHaveValue('')
        await ownSearch.fill('own words')
        await saveScreenshot(page, 'github-issues-created-by-me-no-gh')
        // Main lists them only for an account gh confirms, and checks what it is asked.
        expect(
          await page.evaluate<unknown>(
            "window.desktop.readAuthoredIssues({ account: { host: 'github.com', login: 'ada' }, state: 'open', more: null })"
          )
        ).toEqual({ status: 'unavailable' })
        await expect(
          page.evaluate<unknown>(
            "window.desktop.readAuthoredIssues({ account: { host: 'github.com', login: 'ada' }, state: 'merged', more: null })"
          )
        ).rejects.toThrow('Your issues couldn’t be read.')
        await expect(
          page.evaluate<unknown>(
            "window.desktop.readAuthoredIssues({ account: { host: 'example.com', login: 'ada' }, state: 'open', more: null })"
          )
        ).rejects.toThrow('Your issues couldn’t be read.')
        // Leaving takes its search with it; the queue's own comes back.
        await incoming.click()
        await expect(queueSearch).toHaveValue('queue words')
        await createdByMe.click()
        await expect(ownSearch).toHaveValue('')
        await expect(hideTasks).toHaveAttribute('aria-pressed', 'true')
        await show.getByRole('button', { name: 'All', exact: true }).click()
        await show.getByRole('button', { name: 'Issues', exact: true }).click()
        await expect(incoming).toHaveAttribute('aria-pressed', 'true')
        await expect(queueSearch).toHaveValue('queue words')

        // There are no pins: what is tracked is managed in the main area.
        await expect(
          sidePanel(page, 'GitHub').getByRole('button', { name: 'Manage repositories' })
        ).toBeVisible()
        await expect(page.getByRole('button', { name: /Pin|Manage sources/ })).toHaveCount(0)
        await saveScreenshot(page, 'github-attention-no-gh')

        // Repositories is the view's other destination: same scope, Attention's filter kept.
        const panel = sidePanel(page, 'GitHub')
        // The scope counts what the destination does; with nothing read there is nothing to browse.
        await expect(panel.getByRole('heading', { name: 'Scope · needs attention' })).toBeVisible()
        await expect(panel.getByRole('button', { name: /^Browse all/ })).toHaveCount(0)
        await panel.getByRole('button', { name: 'Current workspace' }).press('Enter')
        // Created by me starts across every repository, and gives the narrower scope back.
        await createdByMe.click()
        await expect(panel.getByRole('button', { name: 'All repositories' })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await expect(main.getByRole('combobox', { name: 'Repository' })).toHaveText(
          'All repositories'
        )
        // Refresh asks gh again first: still without it, it says so, and Created by me stays.
        const ownRefresh = 'Check your GitHub account, then read the issues you opened again'
        const headerRefresh = main.getByRole('button', { name: 'Refresh' })
        await expect(headerRefresh).toHaveAttribute('title', ownRefresh)
        await headerRefresh.click()
        await expect(main).toContainText('gh auth login')
        await expect(createdByMe).toHaveAttribute('aria-pressed', 'true')
        // The side panel's Refresh is Created by me's too, and says so; neither stays busy after.
        const panelRefresh = panel.getByRole('button', { name: 'Refresh' })
        await panelRefresh.hover()
        await expect(page.getByRole('tooltip')).toHaveText(ownRefresh)
        await panelRefresh.click()
        await expect(main).toContainText('gh auth login')
        await expect(createdByMe).toHaveAttribute('aria-pressed', 'true')
        await expect(panelRefresh).toBeEnabled()
        await expect(headerRefresh).toBeEnabled()
        await incoming.click()
        await expect(headerRefresh).toHaveAttribute(
          'title',
          'Read your pull requests and incoming issues from GitHub again'
        )
        await expect(panel.getByRole('button', { name: 'Current workspace' })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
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
        await expect(panel.getByRole('heading', { name: 'Scope · failing checks' })).toBeVisible()
        await expect(panel.getByRole('button', { name: 'Current workspace' })).not.toHaveAttribute(
          'aria-description'
        )
        // Nor a search, filter or row action over a listing this opening didn't read.
        await expect(main.getByRole('searchbox', { name: 'Find a repository' })).toHaveCount(0)
        await expect(main.getByRole('group', { name: 'Filters' })).toHaveCount(0)
        await expect(main.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
        // Actions runs are read only for a repository main confirms; without gh, none is, and a
        // refused listing leaves nothing behind to page through or expand.
        expect(
          await page.evaluate<unknown>(
            "window.desktop.openActionsRuns({ account: { host: 'github.com', login: 'ada' }, repository: 'ada/tool' }, 1)"
          )
        ).toEqual({ status: 'refused', reason: 'no-gh' })
        expect(await page.evaluate<unknown>('window.desktop.moreActionsRuns(1)')).toEqual({
          status: 'problem',
          problem: 'changed'
        })
        expect(
          await page.evaluate<unknown>('window.desktop.readActionsJobs(1, 30433642, 1)')
        ).toEqual({ status: 'problem', problem: 'changed' })
        await expect(
          page.evaluate<unknown>(
            "window.desktop.openActionsRuns({ account: { host: 'evil.example', login: 'ada' }, repository: 'ada/tool' }, 2)"
          )
        ).rejects.toThrow('The repository’s Actions runs couldn’t be read.')
        // The page names its request by a positive number; anything else is no request.
        await expect(
          page.evaluate<unknown>(
            "window.desktop.openActionsRuns({ account: { host: 'github.com', login: 'ada' }, repository: 'ada/tool' }, -1)"
          )
        ).rejects.toThrow('The repository’s Actions runs couldn’t be read.')
        expect(await page.evaluate<unknown>('window.desktop.closeActionsRuns(1)')).toBeUndefined()
        // So are releases: no listing is left to page through, and no notes are read for a
        // release main never listed.
        expect(
          await page.evaluate<unknown>(
            "window.desktop.openReleaseHistory({ account: { host: 'github.com', login: 'ada' }, repository: 'ada/tool' }, 1)"
          )
        ).toEqual({ status: 'refused', reason: 'no-gh' })
        expect(await page.evaluate<unknown>('window.desktop.moreReleaseHistory(1)')).toEqual({
          status: 'problem',
          problem: 'changed'
        })
        expect(await page.evaluate<unknown>('window.desktop.readReleaseNotes(1, 7)')).toEqual({
          status: 'problem',
          problem: 'changed'
        })
        await expect(
          page.evaluate<unknown>(
            "window.desktop.openReleaseHistory({ account: { host: 'github.com', login: 'ada' }, repository: '../tool' }, 2)"
          )
        ).rejects.toThrow('The repository’s releases couldn’t be read.')
        expect(
          await page.evaluate<unknown>('window.desktop.closeReleaseHistory(1)')
        ).toBeUndefined()
        const lists = main.getByRole('group', { name: 'Repositories list' })
        await lists.getByRole('button', { name: 'Releases' }).click()
        await expect(main.getByRole('region', { name: 'Recent releases' })).toBeVisible()
        await expect(main.getByRole('region', { name: 'Repository health' })).toHaveCount(0)
        await lists.getByRole('button', { name: 'Health' }).click()
        await expect(main.getByRole('region', { name: 'Repository health' })).toBeVisible()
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

test('Manage repositories opens in the main area over the destination and scope, Back and Escape return to them, and tracking without gh changes nothing', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [home, cleanHome] = await makeTempDir('home')
  // git, sh and the login shell, nothing else: no gh, so nothing is read or tracked.
  const [bin, cleanBin] = await makeTempDir('bin')
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  // A login shell, as macOS starts, puts the system's own folders on the PATH first.
  await writeFile(join(home, '.bash_profile'), `PATH='${bin}'\n`)
  // The GitHub view's file as an earlier version left it: pins, one with a workflow field.
  const legacy = `${JSON.stringify({
    version: 1,
    accounts: [
      {
        host: 'github.com',
        login: 'ada',
        syncedAt: null,
        pages: [],
        triage: {},
        pins: [
          { repository: 'acme/widgets', field: 'Workflow' },
          { repository: 'acme/gears', field: null }
        ]
      }
    ]
  })}\n`
  await writeFile(join(userData, 'github-attention.json'), legacy)
  try {
    await withApp(
      async (app, page) => {
        const github = viewButton(page, 'GitHub')
        const panel = sidePanel(page, 'GitHub')
        const main = page.getByRole('main', { name: 'GitHub' })
        const manage = panel.getByRole('button', { name: 'Manage repositories' })
        const destinations = panel.getByRole('list', { name: 'GitHub destinations' })
        const heading = main.getByRole('heading', { name: 'Manage repositories', level: 1 })

        await github.click()
        await panel.getByRole('button', { name: 'Current workspace' }).click()
        await destinations.getByRole('button', { name: 'Repositories' }).click()
        await expect(main.getByRole('heading', { name: 'Repositories', level: 1 })).toBeVisible()

        // Opened with the keyboard, it takes the main area; no destination shows as chosen.
        await manage.focus()
        await page.keyboard.press('Enter')
        await expect(heading).toBeVisible()
        await expect(manage).toHaveAttribute('aria-pressed', 'true')
        await expect(destinations.getByRole('button', { name: 'Repositories' })).toHaveAttribute(
          'aria-pressed',
          'false'
        )
        await expect(main).toContainText('nothing can be tracked')
        // The destination stays as it was beneath it, out of sight and reach, for Back.
        await expect(main.locator('h1', { hasText: /^Repositories$/ })).toHaveCount(1)
        await expect(main.locator('h1', { hasText: /^Repositories$/ })).toBeHidden()
        await saveScreenshot(page, 'github-manage-repositories-no-gh')

        // Back shows the destination and scope it was opened over, and focuses what opened it.
        await main.getByRole('button', { name: 'Back' }).click()
        await expect(main.getByRole('heading', { name: 'Repositories', level: 1 })).toBeVisible()
        await expect(manage).toBeFocused()
        await expect(panel.getByRole('button', { name: 'Current workspace' })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        // Escape in the view goes Back too.
        await manage.click()
        await expect(heading).toBeVisible()
        await main.getByRole('button', { name: 'Back' }).focus()
        await page.keyboard.press('Escape')
        await expect(main.getByRole('heading', { name: 'Repositories', level: 1 })).toBeVisible()
        await expect(manage).toBeFocused()
        // Choosing a destination leaves it as well.
        await manage.click()
        await destinations.getByRole('button', { name: 'Attention' }).click()
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toBeVisible()
        await expect(manage).toHaveAttribute('aria-pressed', 'false')

        // Main trusts nothing it is sent: an account gh doesn't confirm changes nothing, a name
        // it doesn't track is refused in fixed words, and a malformed request is rejected.
        expect(
          await page.evaluate<unknown>(
            "window.desktop.changeTracking({ account: { host: 'github.com', login: 'ada' }, repository: 'acme/gears', change: 'stop' })"
          )
        ).toEqual({ status: 'unavailable' })
        expect(
          await page.evaluate<unknown>(
            "window.desktop.changeTracking({ account: { host: 'github.com', login: 'ada' }, repository: 'acme/..', change: 'track' })"
          )
        ).toEqual({ status: 'invalid', message: 'Name the repository as owner/repo.' })
        await expect(
          page.evaluate<unknown>(
            "window.desktop.changeTracking({ account: { host: 'example.com', login: 'ada' }, repository: 'acme/gears', change: 'stop' })"
          )
        ).rejects.toThrow('Tracking couldn’t be changed.')
        await expect(
          page.evaluate<unknown>(
            "window.desktop.changeTracking({ account: { host: 'github.com', login: 'ada' }, repository: 'acme/gears', change: 'pin' })"
          )
        ).rejects.toThrow('Tracking couldn’t be changed.')

        // Over the queue in a small window, opening it hides the panel; Back focuses the view's
        // button, as the panel that opened it is gone.
        await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0]
          if (!window) throw new Error('no window')
          window.setContentSize(600, 400)
        })
        await expect(page.locator('main[aria-label="GitHub"]')).toHaveAttribute('inert')
        await manage.click()
        await expect(panel).toHaveCount(0)
        await expect(heading).toBeVisible()
        await main.getByRole('button', { name: 'Back' }).click()
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toBeVisible()
        await expect(github).toBeFocused()
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home, SHELL: join(bin, 'bash') } }
    )
    // Nothing was tracked, stopped or retired: the earlier file is as it was.
    expect(await readFile(join(userData, 'github-attention.json'), 'utf8')).toBe(legacy)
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

test('in the smallest window the GitHub panel shows over the queue, hides with Escape, a click beside it or a choice in it, and every filter and action stays in reach', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [home, cleanHome] = await makeTempDir('home')
  // git, sh and the login shell, nothing else: no gh, so nothing is read.
  const [bin, cleanBin] = await makeTempDir('bin')
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  // The GitHub panel was made wider than it starts.
  await writeFile(
    join(userData, 'window-state.json'),
    JSON.stringify({
      version: 1,
      layout: {
        activeView: 'agents',
        panels: {
          agents: { width: 300, collapsed: false },
          files: { width: 300, collapsed: false },
          search: { width: 300, collapsed: true },
          git: { width: 300, collapsed: false },
          github: { width: 420, collapsed: false }
        },
        notificationsWidth: 380,
        chatWidth: 440,
        commitMessageHeight: 80
      }
    })
  )
  try {
    await withApp(
      async (app, page) => {
        // Each resize is waited on through what it changes on screen, not through time.
        const resize = (width: number, height: number): Promise<void> =>
          app.evaluate(
            ({ BrowserWindow }, size) => {
              const window = BrowserWindow.getAllWindows()[0]
              if (!window) throw new Error('no window')
              window.setContentSize(size.width, size.height)
            },
            { width, height }
          )
        // The page never scrolls sideways, and each control is inside the main area.
        const inReach = async (controls: ReturnType<Page['getByRole']>[]): Promise<void> => {
          const viewport = Number(await page.evaluate('window.innerWidth'))
          expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(viewport)
          const area = await page.getByRole('main', { name: 'GitHub' }).boundingBox()
          if (!area) throw new Error('main area is not rendered')
          for (const control of controls) {
            await expect(control).toBeVisible()
            const box = await control.boundingBox()
            if (!box) throw new Error('control is not rendered')
            expect(box.x).toBeGreaterThanOrEqual(area.x)
            expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width)
          }
        }
        const github = viewButton(page, 'GitHub')
        const panel = sidePanel(page, 'GitHub')
        // Inert content is left out of the accessibility tree, so it is found by its label.
        const covered = page.locator('main[aria-label="GitHub"]')
        const main = page.getByRole('main', { name: 'GitHub' })
        const destinations = panel.getByRole('list', { name: 'GitHub destinations' })

        await github.click()
        await expect(main.getByRole('heading', { name: 'Attention', level: 1 })).toBeVisible()
        await expect(resizeHandle(page, 'GitHub')).toHaveAttribute('aria-valuenow', '420')
        await expect(covered).not.toHaveAttribute('inert')
        const panelWidth = async (): Promise<number> => {
          const box = await panel.boundingBox()
          if (!box) throw new Error('panel is not rendered')
          return box.width
        }
        expect(await panelWidth()).toBe(420)

        await resize(600, 400)
        // Beside the panel the queue would keep a sliver; over it, the panel is capped to leave a
        // strip of the queue to click away.
        await expect(covered).toHaveAttribute('inert')
        await expect(resizeHandle(page, 'GitHub')).toHaveCount(0)
        const over = await panel.boundingBox()
        const under = await covered.boundingBox()
        if (!over || !under) throw new Error('layout is not rendered')
        expect(over.width).toBeLessThan(420)
        expect(over.x + over.width).toBeLessThanOrEqual(under.x + under.width - 120)
        expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(
          Number(await page.evaluate('window.innerWidth'))
        )
        await saveScreenshot(page, 'github-narrow-panel-over')

        // A scope chosen in it shows at once, the panel out of the way and focus back on its button.
        await panel.getByRole('button', { name: 'Current workspace' }).click()
        await expect(panel).toHaveCount(0)
        await expect(covered).not.toHaveAttribute('inert')
        await expect(github).toBeFocused()
        await expect(main.getByText('Current workspace', { exact: true })).toBeVisible()

        // Opened from its button, the panel takes focus; Tab goes on to its controls, never into the
        // queue it covers (the activity and status bars stay reachable).
        await page.keyboard.press('Enter')
        await expect(panel).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(panel.getByRole('button', { name: 'Refresh' })).toBeFocused()
        // Escape closes what is open in the panel first, its button's tip here, then the panel.
        await expect(page.getByRole('tooltip')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('tooltip')).toHaveCount(0)
        await expect(covered).toHaveAttribute('inert')
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
        await expect(github).toBeFocused()

        // A click on the covered queue hides the panel and does nothing else.
        await github.click()
        await expect(covered).toHaveAttribute('inert')
        const queue = await covered.boundingBox()
        if (!queue) throw new Error('main area is not rendered')
        await page.mouse.click(queue.x + queue.width - 20, queue.y + queue.height / 2)
        await expect(panel).toHaveCount(0)
        await expect(github).toBeFocused()

        // The filters fold into one labelled picker beside the search, the actions still there.
        const show = main.getByRole('combobox', { name: 'Show' })
        await expect(main.getByRole('group', { name: 'Show' })).toHaveCount(0)
        const queueSearch = main.getByRole('searchbox', { name: 'Find a pull request or issue' })
        await inReach([main.getByRole('button', { name: 'Refresh' }), show, queueSearch])
        await queueSearch.fill('queue words')
        await show.click()
        await page.getByRole('option', { name: 'Security' }).click()
        await expect(show).toHaveText('Security')
        const securitySearch = main.getByRole('searchbox', { name: 'Find a Dependabot alert' })
        await expect(securitySearch).toHaveValue('')
        await inReach([main.getByRole('button', { name: 'Refresh' }), show, securitySearch])
        await show.click()
        await page.getByRole('option', { name: 'Issues' }).click()
        await expect(show).toHaveText('Issues')
        await expect(queueSearch).toHaveValue('queue words')
        await saveScreenshot(page, 'github-narrow-queue')

        // Issues' own controls stay in reach too; what each view lists is still read out.
        const issueViews = main.getByRole('group', { name: 'Issues' })
        await issueViews.getByRole('button', { name: 'Created by me' }).click()
        await expect(issueViews).toHaveAccessibleDescription(/^Issues you opened in any repository/)
        const ownSearch = main.getByRole('searchbox', { name: 'Find one of your issues' })
        await expect(ownSearch).toHaveValue('')
        await inReach([
          issueViews.getByRole('button', { name: /^Incoming/ }),
          issueViews.getByRole('button', { name: 'Created by me' }),
          main.getByRole('group', { name: 'Issue state' }).getByRole('button', { name: 'Closed' }),
          main.getByRole('button', { name: 'Hide workflow tasks' }),
          main.getByRole('combobox', { name: 'Repository' }),
          main.getByRole('button', { name: 'About Created by me' }),
          main.getByRole('button', { name: 'Refresh' }),
          ownSearch
        ])
        await saveScreenshot(page, 'github-narrow-created-by-me')
        await issueViews.getByRole('button', { name: /^Incoming/ }).click()
        await expect(queueSearch).toHaveValue('queue words')
        await inReach([
          issueViews.getByRole('button', { name: /^Incoming/ }),
          issueViews.getByRole('button', { name: 'Created by me' }),
          main.getByRole('button', { name: 'About Incoming issues' }),
          main.getByRole('button', { name: 'Refresh' }),
          queueSearch
        ])
        // Info popover stays within the narrow viewport and returns focus to its button on Escape.
        const narrowInfo = main.getByRole('button', { name: 'About Incoming issues' })
        await narrowInfo.click()
        const infoPopover = page.getByRole('dialog')
        await expect(infoPopover).toBeVisible()
        const popoverBox = await infoPopover.boundingBox()
        const narrowViewport = Number(await page.evaluate('window.innerWidth'))
        if (!popoverBox) throw new Error('info popover is not rendered')
        expect(popoverBox.x).toBeGreaterThanOrEqual(0)
        expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(narrowViewport)
        expect(await page.evaluate('document.documentElement.scrollWidth')).toBe(narrowViewport)
        await page.keyboard.press('Escape')
        await expect(infoPopover).toHaveCount(0)
        await expect(narrowInfo).toBeFocused()

        // A destination chosen in the panel shows at once too.
        await github.click()
        await destinations.getByRole('button', { name: 'Repositories' }).click()
        await expect(panel).toHaveCount(0)
        await expect(main.getByRole('heading', { name: 'Repositories', level: 1 })).toBeVisible()
        await inReach([main.getByRole('button', { name: 'Refresh' })])
        await github.click()
        await destinations.getByRole('button', { name: 'Attention' }).click()

        // With room for the queue beside it, the panel sits there again, narrowed so the queue keeps
        // its room, and its own width comes back once there is space.
        await github.click()
        await expect(covered).toHaveAttribute('inert')
        await resize(800, 600)
        await expect(covered).not.toHaveAttribute('inert')
        await expect(resizeHandle(page, 'GitHub')).toHaveAttribute('aria-valuenow', '420')
        expect(await panelWidth()).toBeLessThan(420)
        const beside = await main.boundingBox()
        if (!beside) throw new Error('main area is not rendered')
        expect(beside.width).toBeGreaterThanOrEqual(360)
        await inReach([main.getByRole('button', { name: 'Refresh' }), show, queueSearch])
        await resize(1200, 800)
        await expect(main.getByRole('group', { name: 'Show' })).toBeVisible()
        await expect(show).toHaveCount(0)
        expect(await panelWidth()).toBe(420)
        await expect(resizeHandle(page, 'GitHub')).toHaveAttribute('aria-valuenow', '420')
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home, SHELL: join(bin, 'bash') } }
    )
    // Resizing the window never changed the width saved for the panel.
    const saved: unknown = JSON.parse(await readFile(join(userData, 'window-state.json'), 'utf8'))
    expect(saved).toMatchObject({
      layout: { panels: { github: { width: 420, collapsed: false } } }
    })
  } finally {
    await cleanBin()
    await cleanHome()
    await cleanUserData()
  }
})
