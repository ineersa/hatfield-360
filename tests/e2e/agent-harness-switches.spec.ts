import { expect, test } from '@playwright/test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { settingsWritten } from './settings-file'
import { seedWorkspace } from './workspace-seed'

/** The DOM members the key recorder uses: the E2E tests compile without DOM types. */
type KeyTarget = {
  dataset: Record<string, string | undefined>
  addEventListener: (
    type: 'keydown',
    listener: (event: { key: string }) => void,
    capture: boolean
  ) => void
}

test('a harness and Librarian turned off in Settings are neither offered nor run, and a harness turned back on is', async () => {
  const [made, cleanDir] = await makeTempDir('harness-switches')
  const project = join(await realpath(made), 'app')
  await mkdir(join(project, '.hatfield'), { recursive: true })
  await writeFile(join(project, '.hatfield', 'state.sqlite'), 'store')
  // A Hatfield whose catalog always fails: its error shows whenever the app runs it.
  const script = join(made, 'rejecting-hatfield.mjs')
  await writeFile(script, `console.log('  #message: "No catalog here."')\nprocess.exit(255)\n`)
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'project' }])
  try {
    await writeFile(
      join(userData, 'settings.json'),
      JSON.stringify({
        'terminal.gpuAcceleration': false,
        'agents.hatfield': { executable: process.execPath, args: [script] },
        'agents.hatfield.enabled': false,
        'agents.agy.enabled': false,
        'memory.enabled': false
      })
    )
    await withApp(
      async (_app, page) => {
        const recentErrors = () =>
          page.evaluate(async () => {
            const { terminalGeneration } = await globalThis.desktop.getWorkspace()
            return (await globalThis.desktop.getRecentConversations(terminalGeneration)).errors
          })
        expect(await recentErrors()).toEqual([])
        // Librarian's default endpoint is still in Settings: off, nothing is asked of it.
        expect(
          await page.evaluate(
            (path) => globalThis.desktop.searchMemory({ project: path, query: 'x', after: null }),
            project
          )
        ).toEqual({ status: 'unconfigured' })

        const row = page.getByRole('listitem', { name: 'app' })
        await row.click({ button: 'right' })
        await expect(page.getByRole('menuitem', { name: 'Launch Claude' })).toBeVisible()
        await expect(page.getByRole('menuitem', { name: 'Launch Hatfield' })).toHaveCount(0)
        await expect(page.getByRole('menuitem', { name: 'Launch AGY' })).toHaveCount(0)
        await expect(page.getByRole('menuitem', { name: 'Search Memory…' })).toHaveCount(0)
        await saveScreenshot(page, 'harness-switches-menu')
        await page.getByRole('menuitem', { name: 'Open Terminal Here' }).click()
        await expect(page.getByRole('button', { name: 'Search Memory', exact: true })).toHaveCount(
          0
        )

        // Search Memory's key is the terminal's again.
        const pane = page.getByRole('tabpanel').getByTestId('terminal-pane')
        await expect(pane.locator('textarea')).toBeFocused()
        await pane.evaluate((element: KeyTarget) => {
          element.dataset.keys = ''
          element.addEventListener(
            'keydown',
            (event) => {
              if (event.key.length === 1) element.dataset.keys += event.key
            },
            true
          )
        })
        await page.keyboard.press('ControlOrMeta+K')
        await expect(pane).toHaveAttribute('data-keys', /^k$/i)

        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        const settings = page.getByRole('main', { name: 'Settings' })
        await settings
          .getByRole('navigation', { name: 'Settings sections' })
          .getByRole('button', { name: 'Agents' })
          .click()
        const useHatfield = settings.getByRole('checkbox', { name: 'Use Hatfield' })
        await expect(useHatfield).not.toBeChecked()
        await expect(settings.getByLabel('Claude executable')).toBeVisible()
        await expect(settings.getByLabel('Hatfield executable')).toHaveCount(0)
        await expect(settings.getByLabel('Librarian MCP endpoint')).toHaveCount(0)
        const chatAgent = settings.getByRole('radiogroup', { name: 'Workspace chat agent' })
        await expect(chatAgent.getByRole('radio')).toHaveCount(1)
        await saveScreenshot(page, 'harness-switches-settings')

        await useHatfield.check()
        await expect(settings.getByLabel('Hatfield executable')).toBeVisible()
        await expect(chatAgent.getByRole('radio')).toHaveCount(2)
        // Recent is read again by itself, now running Hatfield, whose catalog fails.
        const reason = 'Hatfield: could not read the app catalog (exit 255: No catalog here.).'
        const bell = page.getByRole('navigation', { name: 'Tool windows' })
        await bell.getByRole('button', { name: 'Notifications (1)' }).click()
        await expect(
          page.getByRole('complementary', { name: 'Notifications panel' })
        ).toContainText(reason)
        await settingsWritten(page, 'agents.agy.enabled', false)
        expect(await recentErrors()).toEqual([reason])
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
  }
})
