import { expect, test, type Page } from '@playwright/test'
import { accessSync, constants } from 'node:fs'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { settingsWritten } from './settings-file'

const views = (page: Page) => page.getByRole('navigation', { name: 'Views' })
const viewButton = (page: Page, name: string) =>
  views(page).getByRole('button', { name, exact: true })
const settingsMain = (page: Page) => page.getByRole('main', { name: 'Settings' })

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

/** A saved layout on `activeView`, with panel widths of its own. */
const layout = (activeView: string): string =>
  JSON.stringify({
    version: 1,
    layout: {
      activeView,
      panels: {
        agents: { width: 300, collapsed: false },
        files: { width: 300, collapsed: false },
        search: { width: 300, collapsed: false },
        git: { width: 300, collapsed: false },
        tasks: { width: 340, collapsed: false },
        github: { width: 420, collapsed: false }
      },
      notificationsWidth: 380,
      chatWidth: 440,
      commitMessageHeight: 80
    }
  })

/** What a direct call over the bridge answers: its value, or the error main refused it with. */
const outcome = (page: Page, call: string): Promise<string> =>
  page.evaluate(
    `(${call}).then((value) => 'resolved ' + JSON.stringify(value ?? null), (error) => 'rejected ' + String(error))`
  )

test('Tasks and GitHub turn off and on independently: their views go, main refuses their calls, and a saved layout never brings one back', async () => {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [home, cleanHome] = await makeTempDir('home')
  // git and the shells, nothing else: no gh, wherever the system keeps one.
  const [bin, cleanBin] = await makeTempDir('bin')
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  const env = { PATH: bin, HOME: home, SHELL: join(bin, 'bash') }
  await writeFile(join(userData, 'window-state.json'), layout('github'))
  try {
    await withApp(
      async (_app, page) => {
        await expect(viewButton(page, 'GitHub')).toHaveAttribute('aria-pressed', 'true')
        await viewButton(page, 'Settings').click()
        await settingsMain(page)
          .getByRole('navigation', { name: 'Settings sections' })
          .getByRole('button', { name: 'Activity bar' })
          .click()
        const tasks = settingsMain(page).getByRole('checkbox', { name: /^Tasks/ })
        const github = settingsMain(page).getByRole('checkbox', { name: /^GitHub/ })
        await expect(tasks).toBeChecked()
        await expect(github).toBeChecked()
        await expect(settingsMain(page).getByRole('button', { name: 'Reset GitHub' })).toHaveCount(
          0
        )

        // Off while it is the view behind Settings: Settings stays, and Agents takes its place.
        await github.uncheck()
        await settingsWritten(page, 'github.enabled', false)
        await expect(viewButton(page, 'GitHub')).toHaveCount(0)
        await expect(settingsMain(page)).toBeVisible()
        await expect(settingsMain(page).getByRole('button', { name: 'Reset GitHub' })).toBeVisible()
        await saveScreenshot(page, 'feature-switches-settings')
        await viewButton(page, 'Settings').click()
        await expect(viewButton(page, 'Agents')).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByRole('main', { name: 'Agents' })).toBeVisible()

        // Main refuses GitHub's calls made straight over the bridge; stopping a brief stays open.
        const githubOff = 'rejected Error: Error invoking remote method'
        for (const call of [
          'desktop.readAttention()',
          'desktop.refreshAttention()',
          'desktop.readDependabot()',
          'desktop.readRepositoryHealth()',
          "desktop.previewAttentionBrief({ scope: { kind: 'all' }, filter: 'all', query: '', basis: '' })"
        ]) {
          const answer = await outcome(page, call)
          expect(answer).toContain(githubOff)
          expect(answer).toContain('GitHub is turned off in Settings.')
        }
        expect(await outcome(page, 'desktop.cancelAttentionBrief()')).toBe('resolved null')
        // Tasks still reads its own board with GitHub off.
        expect(
          await outcome(page, "desktop.readTaskBoard({ done: false, reread: 'none' })")
        ).toMatch(/^resolved /)
        // So does looking up where a task's agent could start: no workspace folder names it.
        expect(await outcome(page, "desktop.taskDestinations('acme/app')")).toMatch(
          /^resolved \{"generation":\d+,"destinations":\[\]\}$/
        )
        await viewButton(page, 'Tasks').click()
        await expect(
          page.getByRole('complementary', { name: 'Tasks panel' }).getByRole('heading', {
            name: 'Tasks'
          })
        ).toBeVisible()

        // Tasks off too, from its own view.
        await viewButton(page, 'Settings').click()
        await tasks.uncheck()
        await settingsWritten(page, 'tasks.enabled', false)
        await expect(viewButton(page, 'Tasks')).toHaveCount(0)
        await viewButton(page, 'Settings').click()
        await expect(viewButton(page, 'Agents')).toHaveAttribute('aria-pressed', 'true')
        for (const call of [
          "desktop.readTaskBoard({ done: false, reread: 'none' })",
          'desktop.readTaskHistory({ kind: "open", scope: { kind: "workspace" }, repositories: [] })',
          "desktop.taskDestinations('acme/app')"
        ])
          expect(await outcome(page, call)).toContain('Tasks is turned off in Settings.')
        expect(await outcome(page, 'desktop.closeTaskHistory()')).toBe('resolved null')
        expect(await outcome(page, "desktop.cancelTaskHistory('gone')")).toBe('resolved null')
        await saveScreenshot(page, 'feature-switches-both-off')

        // GitHub back on: its button returns without taking over, and main answers again.
        await viewButton(page, 'Settings').click()
        await settingsMain(page).getByRole('button', { name: 'Reset GitHub' }).click()
        await expect(github).toBeChecked()
        await expect(viewButton(page, 'GitHub')).toBeVisible()
        await viewButton(page, 'Settings').click()
        await expect(viewButton(page, 'Agents')).toHaveAttribute('aria-pressed', 'true')
        expect(await outcome(page, 'desktop.readAttention()')).toBe('resolved {"status":"no-gh"}')
        expect(JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))).toMatchObject({
          'tasks.enabled': false
        })
      },
      { userDataDir: userData, env }
    )

    // A layout saved on Tasks, which Settings has off: Agents shows and is saved, the rest stays.
    await writeFile(join(userData, 'window-state.json'), layout('tasks'))
    await withApp(
      async (_app, page) => {
        await expect(viewButton(page, 'Agents')).toHaveAttribute('aria-pressed', 'true')
        await expect(viewButton(page, 'Tasks')).toHaveCount(0)
        await expect(viewButton(page, 'GitHub')).toBeVisible()
        // Main takes one window's calls in order: the layout it answers with has every save before.
        const saved = await page.evaluate<{
          activeView: string
          panels: Record<string, { width: number }>
        }>('desktop.getShellLayout()')
        expect(saved.activeView).toBe('agents')
        expect(saved.panels['tasks']?.width).toBe(340)
        expect(saved.panels['github']?.width).toBe(420)
      },
      { userDataDir: userData, env }
    )
  } finally {
    await cleanBin()
    await cleanHome()
    await cleanUserData()
  }
})
