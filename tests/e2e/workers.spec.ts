import { expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { seedWorkspace } from './workspace-seed'
import { makeTempDir, withApp } from './launch-app'

const fixture = resolve(__dirname, 'fixtures/worker-scenario.mjs')

/** Types a command into the lead's pane, which is the first tab's. */
async function tell(page: Page, command: string) {
  await page.getByRole('tab').first().click()
  await page.getByTestId('terminal-pane').first().click()
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

test('an agent starts a worker in a workspace folder, hears its reply, closes it and resumes it, also after a restart', async () => {
  const [dir, cleanup] = await makeTempDir('workers')
  const project = join(dir, 'lead-project')
  const folder = join(dir, 'worker-folder')
  await Promise.all([mkdir(project), mkdir(folder)])
  const [userDataDir, cleanUserData] = await seedWorkspace([
    { path: project, kind: 'project' },
    { path: folder, kind: 'folder' }
  ])
  try {
    await writeFile(
      join(userDataDir, 'settings.json'),
      JSON.stringify({
        'terminal.gpuAcceleration': false,
        'agents.claude': { executable: process.execPath, args: [fixture, 'kept'] },
        'agents.hatfield': { executable: 'hatfield-360-e2e-no-agent', args: [] }
      })
    )
    await withApp(
      async (_app, page) => {
        await page
          .getByRole('listitem', { name: 'lead-project', exact: true })
          .click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Launch Claude', exact: true }).click()
        const tabs = page.getByRole('tab')
        const lead = page.getByTestId('terminal-pane').first().locator('.xterm-rows')
        const shown = page.getByRole('tabpanel').getByTestId('terminal-pane').locator('.xterm-rows')
        await expect(lead).toContainText('Lead ready')

        await tell(page, 'start')
        await expect(lead).toContainText('start: ok')
        // The worker's finished turn reaches the lead with its reply.
        await expect(lead).toContainText('Reply: Counted in worker-folder')
        // It opened in a tab of its own, behind the lead's.
        await expect(tabs).toHaveCount(2)
        await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
        await tabs.nth(1).click()
        await expect(shown).toContainText('Worker started with its options')
        await expect(shown).toContainText('Folder: worker-folder')

        await tell(page, 'close')
        await expect(lead).toContainText('close: ok')
        await expect(tabs).toHaveCount(1)
        await tell(page, 'closed')
        await expect(lead).toContainText('Closed workers: 1')

        await tell(page, 'resume')
        await expect(lead).toContainText('resume: ok')
        await expect(lead).toContainText('Reply: Went on')
        await expect(tabs).toHaveCount(2)
        await tabs.nth(1).click()
        await expect(shown).toContainText('Worker resumed its conversation')
        await tell(page, 'close')
        await expect(lead).toContainText('close: ok')
        await expect(tabs).toHaveCount(1)
      },
      { userDataDir }
    )
    // After a restart the lead's restored conversation still has its closed worker and can resume it.
    await withApp(
      async (_app, page) => {
        const tabs = page.getByRole('tab')
        const lead = page.getByTestId('terminal-pane').first().locator('.xterm-rows')
        await expect(tabs).toHaveCount(1)
        await expect(lead).toContainText('Lead ready')
        await tell(page, 'closed')
        await expect(lead).toContainText('Closed workers: 1')
        await tell(page, 'resume')
        await expect(lead).toContainText('resume: ok')
        await expect(lead).toContainText('Reply: Went on')
        await expect(tabs).toHaveCount(2)
      },
      { userDataDir }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
