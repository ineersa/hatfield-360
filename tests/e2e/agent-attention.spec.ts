import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'

const fixture = resolve(__dirname, 'fixtures/agent-scenario.mjs')
const mac = process.platform === 'darwin'
const keys = {
  nextWaiting: mac ? 'Meta+Alt+KeyW' : 'Alt+Shift+KeyW',
  switchWorkspace: mac ? 'Meta+Alt+KeyR' : 'Alt+Shift+KeyR'
}
const output = (pane: Locator) => pane.locator('.xterm-rows')
const pane = (page: Page, provider: string) =>
  page.getByRole('tabpanel', { name: provider }).getByTestId('terminal-pane')
const viewButton = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name, exact: true })
const summary = (page: Page) => page.getByRole('group', { name: 'Agent summary' })
const attentionDot = (page: Page) => viewButton(page, 'Agents').getByTestId('agents-attention')

async function seed() {
  const [dir, cleanup] = await makeTempDir('attention')
  const project = join(dir, 'agent-project')
  const sideProject = join(dir, 'side-project')
  const userDataDir = join(dir, 'user-data')
  await mkdir(project)
  await mkdir(sideProject)
  await mkdir(join(userDataDir, 'workspaces'), { recursive: true })
  await writeFile(
    join(userDataDir, 'workspaces/default.hatfield-workspace'),
    JSON.stringify({ version: 1, folders: [{ path: project }, { path: sideProject }] })
  )
  // Saved in Hatfield's own workspaces folder, so the switcher always lists it.
  await writeFile(
    join(userDataDir, 'workspaces/side.hatfield-workspace'),
    JSON.stringify({ version: 1, folders: [{ path: sideProject }] })
  )
  await writeFile(
    join(userDataDir, 'settings.json'),
    JSON.stringify({
      'terminal.gpuAcceleration': false,
      'agents.hatfield': {
        executable: process.execPath,
        args: [fixture, 'hatfield', 'hatfield-e2e', 'attention']
      },
      'agents.claude': {
        executable: process.execPath,
        args: [fixture, 'claude', 'a3f91c2d-3691-4c2f-b54f-e4db8704bbc1', 'attention']
      }
    })
  )
  return { project, userDataDir, cleanup }
}

/** Types a scenario command into the focused pane and waits for the fixture's acknowledgement. */
async function typeCommand(page: Page, target: Locator, text: string) {
  await expect(target.locator('textarea')).toBeFocused()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
  await expect(output(target)).toContainText(`ACK ${text}: accepted`)
}

test('New Session launches agents; waiting ones show in the status bar and on the Agents button, and the jump key visits each', async () => {
  test.skip(process.platform === 'win32', 'The agent reporting transport is Unix only')
  const { userDataDir, cleanup } = await seed()
  try {
    await withApp(
      async (_app, page) => {
        const agentsPanel = page.getByRole('complementary', { name: 'Agents panel' })
        await expect(agentsPanel.getByRole('listitem', { name: 'agent-project' })).toBeVisible()
        await expect(summary(page)).toHaveCount(0)

        // Two projects: the toolbar's New Session asks which one.
        await agentsPanel.getByRole('button', { name: 'New Session' }).click()
        const toolbarMenu = page.getByRole('menu', { name: 'New Session' })
        await toolbarMenu.getByRole('menuitem', { name: 'agent-project' }).click()
        await page
          .getByRole('menu', { name: 'agent-project' })
          .getByRole('menuitem', { name: 'Launch Hatfield' })
          .click()
        const hatfield = pane(page, 'Hatfield')
        // The new pane has the keys once the menu closes.
        await typeCommand(page, hatfield, 'start')
        await expect(summary(page)).toHaveText('1 working·0 needs input')
        await expect(summary(page).getByRole('button', { name: /needs input/ })).toBeDisabled()

        // The strip's New Session starts in the active pane's folder, as New Terminal does.
        await page
          .getByRole('main', { name: 'Agents' })
          .getByRole('button', { name: 'New Session' })
          .click()
        const stripMenu = page.getByRole('menu', { name: 'New Session' })
        await expect(stripMenu).toContainText('In agent-project')
        await stripMenu.getByRole('menuitem', { name: 'Launch Claude' }).click()
        const claude = pane(page, 'Claude')
        await typeCommand(page, claude, 'start')
        await expect(summary(page)).toHaveText('2 working·0 needs input')
        await typeCommand(page, claude, 'wait')
        await page.getByRole('tab', { name: /^Hatfield/ }).click()
        await hatfield.click()
        await typeCommand(page, hatfield, 'wait')
        await expect(summary(page)).toHaveText('0 working·2 needs input')

        // A muted agent's wait is left out of the counts, the dot and the jumps.
        const hatfieldRow = agentsPanel.getByRole('button', { name: /^Hatfield #/ })
        await hatfieldRow.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Mute', exact: true }).click()
        await expect(summary(page)).toHaveText('0 working·1 needs input')

        await expect(attentionDot(page)).toHaveCount(0)
        await viewButton(page, 'Files').click()
        await expect(attentionDot(page)).toBeVisible()
        await expect(viewButton(page, 'Agents')).toHaveAttribute(
          'aria-description',
          '1 agent needs input'
        )
        await saveScreenshot(page, 'agent-attention/files-view-badge')

        await page.keyboard.press(keys.nextWaiting)
        await expect(viewButton(page, 'Agents')).toHaveAttribute('aria-pressed', 'true')
        await expect(attentionDot(page)).toHaveCount(0)
        await expect(claude.locator('textarea')).toBeFocused()
        // The only unmuted waiting agent is already shown: the key stays on it.
        await page.keyboard.press(keys.nextWaiting)
        await expect(claude.locator('textarea')).toBeFocused()

        await hatfieldRow.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Unmute', exact: true }).click()
        await expect(summary(page)).toHaveText('0 working·2 needs input')
        // From the shown waiting pane, each press moves on to the next, then wraps.
        await claude.click()
        await page.keyboard.press(keys.nextWaiting)
        await expect(hatfield.locator('textarea')).toBeFocused()
        await page.keyboard.press(keys.nextWaiting)
        await expect(claude.locator('textarea')).toBeFocused()
        await summary(page).getByRole('button', { name: '2 needs input' }).click()
        await expect(hatfield.locator('textarea')).toBeFocused()

        // Settings covers the Agents view too, so the dot shows there.
        await viewButton(page, 'Settings').click()
        await expect(attentionDot(page)).toBeVisible()
        await summary(page).getByRole('button', { name: '2 needs input' }).click()
        await expect(viewButton(page, 'Settings')).toHaveAttribute('aria-pressed', 'false')
        await expect(claude.locator('textarea')).toBeFocused()
        await saveScreenshot(page, 'agent-attention/status-bar-summary')

        await typeCommand(page, claude, 'resolve')
        await page.getByRole('tab', { name: /^Hatfield/ }).click()
        await hatfield.click()
        await typeCommand(page, hatfield, 'resolve')
        await expect(summary(page)).toHaveText('2 working·0 needs input')
        await viewButton(page, 'Files').click()
        await expect(attentionDot(page)).toHaveCount(0)
      },
      { userDataDir }
    )
  } finally {
    await cleanup()
  }
})

test('the status bar Workspace Switcher opens from its key, lists recent workspaces and switches', async () => {
  const { userDataDir, cleanup } = await seed()
  try {
    await withApp(
      async (_app, page) => {
        const switcher = page.getByRole('button', { name: 'Switch Workspace (Default Workspace)' })
        await expect(switcher).toBeVisible()
        await page.keyboard.press(keys.switchWorkspace)
        const menu = page.getByRole('menu', { name: 'Switch Workspace' })
        await expect(menu.getByRole('menuitem')).toHaveText([
          /^Default Workspace/,
          /^side/,
          'New Workspace',
          'Open Workspace…'
        ])
        await expect(
          menu.getByRole('menuitem', { name: 'Default Workspace (current)' })
        ).toHaveAttribute('aria-disabled', 'true')
        await saveScreenshot(page, 'agent-attention/workspace-switcher')
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)

        await switcher.click()
        await menu.getByRole('menuitem', { name: 'side', exact: true }).click()
        await expect(page).toHaveTitle('side — Hatfield 360')
        await expect(page.getByRole('button', { name: 'Switch Workspace (side)' })).toBeVisible()
        await expect(
          page
            .getByRole('list', { name: 'Workspace folders' })
            .getByRole('listitem', { name: 'side-project' })
        ).toBeVisible()
      },
      { userDataDir }
    )
  } finally {
    await cleanup()
  }
})
