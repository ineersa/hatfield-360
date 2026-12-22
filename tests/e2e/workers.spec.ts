import { expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { seedWorkspace } from './workspace-seed'
import { makeTempDir, withApp } from './launch-app'

const fixture = resolve(__dirname, 'fixtures/worker-scenario.mjs')

/** Types a command into the lead's pane; its tab is the first unless a pinned one leads the strip. */
async function tell(page: Page, command: string, tab = 0) {
  await page.getByRole('tab').nth(tab).click()
  await page.getByRole('tabpanel').getByTestId('terminal-pane').click()
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

test('an agent starts a worker in a workspace folder, hears its reply, closes it and resumes it, also after a restart', async () => {
  const [dir, cleanup] = await makeTempDir('workers')
  const project = join(dir, 'lead-project')
  const folder = join(dir, 'worker-folder')
  const hidden = join(dir, 'hidden-folder')
  const catalog = join(dir, 'claude')
  const env = { CLAUDE_CONFIG_DIR: catalog, H360_WORKER_TEST_CATALOG: catalog }
  await Promise.all([mkdir(project), mkdir(folder), mkdir(hidden)])
  const [userDataDir, cleanUserData] = await seedWorkspace([
    { path: project, kind: 'project' },
    { path: folder, kind: 'project' },
    { path: hidden, kind: 'folder' }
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
        const workerRow = page.getByRole('button', { name: /· [a-z]+-\d+ · lead [a-z]+-\d+$/ })
        await expect(workerRow.getByRole('img', { name: 'Muted' })).toBeVisible()
        await page.getByRole('button', { name: /^Notifications(?: \(\d+\))?$/ }).click()
        await expect(
          page
            .getByRole('complementary', { name: 'Notifications panel' })
            .getByRole('listitem', { name: 'Agent turn completed' })
        ).toHaveCount(0)
        await page.getByRole('button', { name: /^Notifications(?: \(\d+\))?$/ }).click()
        // It opened in a tab of its own, behind the lead's.
        await expect(tabs).toHaveCount(2)
        await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
        // A folder hidden from Projects takes no worker: the Agents list would have no place for it.
        await tell(page, 'hidden')
        await expect(lead).toContainText('hidden: unknown-folder')
        // The Agents list shows who leads whom.
        await expect(
          page.getByRole('button', { name: /· [a-z]+-\d+ · lead [a-z]+-\d+$/ })
        ).toBeVisible()
        await expect(page.getByRole('button', { name: /· [a-z]+-\d+ · 1 worker$/ })).toBeVisible()
        await page.screenshot({})
        await page.screenshot({})
        await tabs.nth(1).click()
        await expect(shown).toContainText('Worker started with its options')
        await expect(shown).toContainText('Folder: worker-folder')

        // A worker the user pinned stays open, and its lead is told so.
        await tabs.nth(1).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Pin Session' }).click()
        await expect(tabs.first()).toHaveAccessibleName(/ · pinned$/)
        await tell(page, 'close', 1)
        await expect(lead).toContainText('close: pinned')
        await expect(tabs).toHaveCount(2)
        await tabs.first().click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Unpin Session' }).click()
        await expect(tabs.nth(1)).toBeVisible()
        await expect(page.getByRole('tab', { name: / · pinned$/ })).toHaveCount(0)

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
        await expect(workerRow.getByRole('img', { name: 'Muted' })).toBeVisible()
        await workerRow.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Unmute', exact: true }).click()
        await expect(workerRow.getByRole('img', { name: 'Muted' })).toHaveCount(0)
      },
      { userDataDir, env }
    )
    // After a restart the lead's restored conversation has its workers back, open and closed.
    await withApp(
      async (_app, page) => {
        const tabs = page.getByRole('tab')
        const shown = page.getByRole('tabpanel').getByTestId('terminal-pane').locator('.xterm-rows')
        // Both panes are ready before querying the final relation, independent of registration order.
        await expect(tabs).toHaveCount(2)
        await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
        await expect(shown).toContainText('Restored worker:')
        // Claude's conversation loses its effort on a resume, so the requested one is passed again.
        await expect(shown).toContainText('Restored with: --effort low.')
        await tabs.first().click()
        await expect(shown).toContainText('Lead ready')
        await tell(page, 'workers')
        await expect(shown).toContainText('Open workers: 1')
        await expect(
          page
            .getByRole('button', { name: /· [a-z]+-\d+ · lead [a-z]+-\d+$/ })
            .getByRole('img', { name: 'Muted' })
        ).toHaveCount(0)
        await tell(page, 'close')
        await expect(shown).toContainText('close: ok')
        await expect(tabs).toHaveCount(1)
        await tell(page, 'closed')
        await expect(shown).toContainText('Closed workers: 1')
        await tell(page, 'resume')
        await expect(shown).toContainText('resume: ok')
        await expect(shown).toContainText('Reply: Went on')
        await expect(tabs).toHaveCount(2)
      },
      { userDataDir, env }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
