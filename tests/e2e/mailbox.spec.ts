import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AgentSnapshot } from '../../src/shared/agent-api'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const fixture = resolve(__dirname, 'fixtures/worker-scenario.mjs')

test("an agent's mailbox shows its workers' notices and the mail it sends, updating while open", async () => {
  const [dir, cleanup] = await makeTempDir('mailbox')
  const project = join(dir, 'lead-project')
  const folder = join(dir, 'worker-folder')
  await Promise.all([mkdir(project), mkdir(folder)])
  const [userDataDir, cleanUserData] = await seedWorkspace([
    { path: project, kind: 'project' },
    { path: folder, kind: 'project' }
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
        const lead = page.getByTestId('terminal-pane').first().locator('.xterm-rows')
        await expect(lead).toContainText('Lead ready')
        await page.getByRole('tabpanel').getByTestId('terminal-pane').click()
        await page.keyboard.type('start')
        await page.keyboard.press('Enter')
        await expect(lead).toContainText('Reply: Counted in worker-folder')

        const row = page.getByRole('button', { name: /· [a-z]+-\d+ · 1 worker$/ })
        await row.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Mailbox' }).click()
        const dialog = page.getByRole('dialog', { name: /^Mailbox · [a-z]+-\d+$/ })
        const mail = dialog.getByRole('list', { name: 'Mail' })
        // The app's notice of the worker's finished turn, with its reply.
        await expect(mail.getByRole('listitem', { name: /^Notice at / }).last()).toContainText(
          'Counted in worker-folder'
        )
        await expect(dialog.getByRole('textbox', { name: 'Filter mail' })).toBeFocused()

        // Mail the lead sends while the dialog is open appears in it, queued for a worker not receiving yet.
        const { sessions } = await page.evaluate<AgentSnapshot>('window.desktop.getAgentSessions()')
        const leadTerminal = sessions.find((session) => session.peer && !session.peer.worker)
        const worker = sessions.find((session) => session.peer?.worker)?.peer?.name ?? ''
        if (!leadTerminal || !worker) throw new Error('Expected a lead and its worker')
        await page.evaluate(
          `window.desktop.writeTerminal(${JSON.stringify(leadTerminal.terminalId)}, 'mail\\r')`
        )
        const sent = mail.getByRole('listitem', { name: new RegExp(`^Sent to ${worker} at `) })
        await expect(sent).toContainText('Status of worker-folder?')
        await expect(sent).toContainText('Queued')
        await page.screenshot({ path: test.info().outputPath('mailbox.png') })

        // The worker as correspondent shows only the mail with it; the filter narrows by text.
        const correspondents = dialog.getByRole('navigation', { name: 'Correspondents' })
        await correspondents.getByRole('button', { name: new RegExp(`^${worker} `) }).click()
        await expect(mail.getByRole('listitem', { name: /^Notice at / })).toHaveCount(0)
        await expect(sent).toBeVisible()
        await dialog.getByRole('textbox', { name: 'Filter mail' }).fill('no such words')
        await expect(dialog.getByRole('status')).toContainText('No mail matches')

        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(row).toBeFocused()

        // The tab's menu opens its agent's mailbox too; arrows move between correspondents.
        const tab = page.getByRole('tab').first()
        await tab.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Mailbox' }).click()
        await expect(dialog).toBeVisible()
        const all = correspondents.getByRole('button', { name: /^All mail / })
        await expect(all).toHaveAttribute('aria-current', 'true')
        await page.keyboard.press('ArrowDown')
        const workerButton = correspondents.getByRole('button', { name: new RegExp(`^${worker} `) })
        await expect(workerButton).toHaveAttribute('aria-current', 'true')
        // In the list itself, focus follows the selection.
        await workerButton.focus()
        await page.keyboard.press('ArrowUp')
        await expect(all).toHaveAttribute('aria-current', 'true')
        await expect(all).toBeFocused()

        // Enough mail to scroll, all returned when the worker closes: each return notice links its message.
        await page.evaluate(
          `window.desktop.writeTerminal(${JSON.stringify(leadTerminal.terminalId)}, ${JSON.stringify('mail\r'.repeat(12))})`
        )
        const sentMail = mail.getByRole('listitem', { name: new RegExp(`^Sent to ${worker} at `) })
        await expect(sentMail).toHaveCount(13)
        await page.evaluate(
          `window.desktop.writeTerminal(${JSON.stringify(leadTerminal.terminalId)}, 'close\\r')`
        )
        await expect(lead).toContainText('close: ok')
        await correspondents.getByRole('button', { name: /^App notices / }).click()
        const returned = mail
          .getByRole('listitem', { name: /^Notice at / })
          .filter({ hasText: 'was not delivered' })
        await expect(returned).toHaveCount(13)
        const quote = returned.first().getByRole('button', { name: /^In reply to: / })
        await quote.click()
        // The notices filter hid the message, so going to it shows all mail.
        await expect(all).toHaveAttribute('aria-current', 'true')
        await expect(sentMail.first()).toContainText('Returned')
        await expect(sentMail.first()).toBeInViewport()
        // Going to the same message again, after scrolling away, brings it back.
        await quote.scrollIntoViewIfNeeded()
        await expect(sentMail.first()).not.toBeInViewport()
        await quote.click()
        await expect(sentMail.first()).toBeInViewport()

        await dialog.getByRole('button', { name: 'Close mailbox' }).click()
        await expect(dialog).toBeHidden()
        await expect(tab).toBeFocused()
      },
      { userDataDir }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
