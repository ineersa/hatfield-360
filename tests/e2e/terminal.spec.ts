import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  launchApp,
  makeTempDir,
  saveScreenshot,
  withApp,
  writeSettings,
  type LaunchedApp
} from './launch-app'
import { settingsWritten } from './settings-file'
import { CLIPBOARD_TAG, keepUserClipboard } from './user-clipboard'

const isWindows = process.platform === 'win32'
// Output that differs from the typed command, so the check sees the shell's answer, not the echo of the keys.
const printTermProgram = isWindows ? 'echo $env:TERM_PROGRAM' : 'echo $TERM_PROGRAM'

/** A user data folder whose workspace holds one project, with the DOM renderer so the test can read the text. */
async function seedProject(): Promise<{
  userData: string
  project: string
  cleanup: () => Promise<void>
}> {
  const [userData, cleanUserData] = await makeTempDir('user-data')
  const [projects, cleanProjects] = await makeTempDir('projects')
  const project = join(projects, 'pty-project')
  await mkdir(project)
  await mkdir(join(userData, 'workspaces'))
  await writeFile(
    join(userData, 'workspaces', 'default.hatfield-workspace'),
    JSON.stringify({ version: 1, folders: [{ path: project }] })
  )
  await writeFile(join(userData, 'settings.json'), '{ "terminal.gpuAcceleration": false }')
  return {
    userData,
    project,
    cleanup: async () => {
      await cleanUserData()
      await cleanProjects()
    }
  }
}

const panes = (page: Page) => page.getByTestId('terminal-pane')

/** The text xterm's DOM renderer shows for the pane. */
const screenText = (pane: Locator) => pane.locator('.xterm-rows')

async function run(page: Page, pane: Locator, command: string): Promise<void> {
  await pane.click()
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

async function openProjectTerminal(page: Page): Promise<void> {
  await page.getByRole('listitem', { name: 'pty-project' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open Terminal Here' }).click()
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function panePid(pane: Locator): Promise<number> {
  await expect(pane).toHaveAttribute('data-pid', /^\d+$/)
  return Number(await pane.getAttribute('data-pid'))
}

test('a terminal opens in the project, runs commands and closes when its shell exits', async () => {
  const { userData, project, cleanup } = await seedProject()
  try {
    await withApp(
      async (_app, page) => {
        // The empty view's button opens a terminal in the first project.
        await page
          .getByRole('main', { name: 'Agents' })
          .getByRole('button', { name: 'New Terminal' })
          .click()
        await expect(page.getByRole('tab', { name: 'pty-project', selected: true })).toBeVisible()
        const pane = panes(page)
        await panePid(pane)
        await run(page, pane, 'pwd')
        await expect(screenText(pane)).toContainText(project)
        await run(page, pane, printTermProgram)
        await expect(screenText(pane)).toContainText('Hatfield360')
        await saveScreenshot(page, 'terminal-single')

        // The default font is the bundled JetBrains Mono, loaded before xterm measured its cells.
        await expect(screenText(pane)).toHaveCSS('font-family', /^"JetBrains Mono Variable"/)
        const bundledFontLoaded = `[...document.fonts].some((face) =>
          face.family.includes('JetBrains Mono Variable') && face.status === 'loaded')`
        expect(await page.evaluate(bundledFontLoaded)).toBe(true)

        // terminal.lineHeight spaces out the rows of an open terminal as soon as it is saved.
        const rowHeight = async (): Promise<number> =>
          (await screenText(pane).locator(':scope > div').first().boundingBox())?.height ?? 0
        const single = await rowHeight()
        expect(single).toBeGreaterThan(0)
        await writeSettings(
          userData,
          '{ "terminal.gpuAcceleration": false, "terminal.lineHeight": 2 }'
        )
        await expect.poll(rowHeight).toBeGreaterThanOrEqual(single * 2 - 1)

        await run(page, pane, 'exit')
        await expect(page.getByRole('tab')).toHaveCount(0)

        // Open Terminal Here does the same from the project's menu, and has the keys at once.
        await openProjectTerminal(page)
        // Keys typed before the shell exists have nowhere to go.
        await panePid(panes(page))
        await page.keyboard.type('echo straight-from-menu')
        await page.keyboard.press('Enter')
        await expect(screenText(panes(page))).toContainText('straight-from-menu')
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanup()
  }
})

test('splits and tabs each get their own shell; closing them ends it, and so does quitting', async () => {
  const { userData, cleanup } = await seedProject()
  const pids: number[] = []
  try {
    await withApp(
      async (_app, page) => {
        await openProjectTerminal(page)
        const firstPid = await panePid(panes(page).first())
        await page.getByRole('button', { name: 'Split Right' }).click()
        await page.getByRole('button', { name: 'Split Down' }).click()
        await expect(panes(page)).toHaveCount(3)
        const splitPid = await panePid(panes(page).last())
        await saveScreenshot(page, 'terminal-splits')

        // A divider takes the arrow keys along its split.
        const divider = page.getByRole('separator', { name: 'Resize panes left and right' })
        await divider.focus()
        const before = Number(await divider.getAttribute('aria-valuenow'))
        await page.keyboard.press('ArrowRight')
        expect(Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(before)

        await panes(page).last().hover()
        await panes(page).last().getByRole('button', { name: 'Close pane' }).click()
        await expect(panes(page)).toHaveCount(2)
        await expect.poll(() => isRunning(splitPid)).toBe(false)

        await page.getByRole('button', { name: 'New Terminal' }).click()
        await expect(page.getByRole('tab')).toHaveCount(2)
        const tabPid = await panePid(page.getByRole('tabpanel').last().getByTestId('terminal-pane'))
        await page.getByRole('button', { name: 'Close pty-project' }).last().click()
        await expect(page.getByRole('tab')).toHaveCount(1)
        await expect.poll(() => isRunning(tabPid)).toBe(false)

        pids.push(firstPid, await panePid(panes(page).last()))
        expect(pids.every(isRunning)).toBe(true)
      },
      { userDataDir: userData }
    )
    // withApp quits the app; no shell outlives it.
    expect(pids.filter(isRunning)).toEqual([])
  } finally {
    await cleanup()
  }
})

/** Drags `source` with the mouse to a point of `target`, given as fractions of its box. */
async function dragPane(
  page: Page,
  source: Locator,
  target: Locator,
  at: { x: number; y: number }
) {
  const from = await source.boundingBox()
  const to = await target.boundingBox()
  if (!from || !to) throw new Error('a pane is not on screen')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width * at.x, to.y + to.height * at.y, { steps: 5 })
}

async function rearrangePanes(page: Page): Promise<void> {
  await panes(page).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rearrange Panes' }).click()
  await expect(page.getByTestId('pane-rearrange-handle')).toHaveCount(2)
}

test(
  'the system keys paste into the terminal and copy its selection',
  { tag: CLIPBOARD_TAG },
  async () => {
    const { userData, cleanup } = await seedProject()
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    try {
      await withApp(
        async (app, page) => {
          const restoreClipboard = await keepUserClipboard(app)
          try {
            await openProjectTerminal(page)
            const pane = panes(page)
            await panePid(pane)
            await app.evaluate(({ clipboard }) => clipboard.writeText('pasted-77'))
            await page.keyboard.type('echo ')
            await page.keyboard.press(`${modifier}+V`)
            // The paste reads main's clipboard first; Enter before it lands would run a bare `echo`.
            await expect(screenText(pane)).toContainText('echo pasted-77')
            await page.keyboard.press('Enter')
            // The output's row, not its text span: xterm replaces a row's spans on every redraw (the
            // prompt coming back, the cursor), but keeps the row, so its box can't vanish mid-read.
            const output = screenText(pane)
              .locator(':scope > div')
              .filter({ hasText: /^\s*pasted-77\s*$/ })
            await expect(output).toBeVisible()

            // xterm's screen layer takes the mouse above its rows: double-click the word, which starts the row.
            const row = await output.boundingBox()
            if (!row) throw new Error('pasted-77 is not on screen')
            await app.evaluate(({ clipboard }) => clipboard.writeText('something-else'))
            await page.mouse.dblclick(row.x + 1, row.y + row.height / 2)
            await page.keyboard.press(`${modifier}+C`)
            await expect
              .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
              .toBe('pasted-77')
          } finally {
            await restoreClipboard()
          }
        },
        { userDataDir: userData }
      )
    } finally {
      await cleanup()
    }
  }
)

test(
  'terminal copy optionally trims indentation without changing output',
  { tag: CLIPBOARD_TAG },
  async () => {
    const { userData, cleanup } = await seedProject()
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    try {
      await withApp(
        async (app, page) => {
          const restoreClipboard = await keepUserClipboard(app)
          try {
            await openProjectTerminal(page)
            const pane = panes(page)
            await panePid(pane)
            const command = isWindows
              ? 'Write-Output "    copy-first  inner  " "" "  copy-last" "copy-end"'
              : "printf '    copy-first  inner  \\n\\n  copy-last\\ncopy-end\\n'"
            await run(page, pane, command)
            const screen = screenText(pane)
            // Whole rows only: the typed command line holds the same words, before the output shows.
            const outputRow = (text: RegExp) =>
              screen.locator(':scope > div').filter({ hasText: text })
            const start = outputRow(/^\s*copy-first\s+inner\s*$/)
            const end = outputRow(/^\s*copy-end\s*$/)
            await expect(end).toBeVisible()
            const select = async (): Promise<{ x: number; y: number }> => {
              const from = await start.boundingBox()
              const to = await end.boundingBox()
              if (!from || !to) throw new Error('Could not locate terminal output rows')
              const point = { x: from.x + 1, y: from.y + from.height / 2 }
              await page.mouse.move(point.x, point.y)
              await page.mouse.down()
              await page.mouse.move(to.x + 1, to.y + to.height / 2, { steps: 5 })
              await page.mouse.up()
              return point
            }
            const copied = async (): Promise<string> =>
              (await app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n')
            const settings = page
              .getByRole('navigation', { name: 'Views' })
              .getByRole('button', { name: 'Settings' })
            await settings.click()
            const trim = page.getByRole('checkbox', { name: 'Trim leading whitespace on copy' })
            await expect(trim).not.toBeChecked()
            await page.getByRole('button', { name: 'Close Settings' }).click()
            await select()
            await page.keyboard.press(`${modifier}+C`)
            await expect.poll(copied).toBe('    copy-first  inner  \n\n  copy-last\n')

            await settings.click()
            await trim.check()
            await settingsWritten(page, 'terminal.gpuAcceleration', false)
            expect(await readFile(join(userData, 'settings.json'), 'utf8')).toContain(
              '"terminal.trimLeadingWhitespaceOnCopy": true'
            )
            await page.getByRole('button', { name: 'Close Settings' }).click()
            await select()
            await page.keyboard.press(`${modifier}+C`)
            await expect.poll(copied).toBe('copy-first  inner  \n\ncopy-last\n')
            await app.evaluate(({ clipboard }) => clipboard.writeText('before context copy'))
            const point = await select()
            await page.mouse.click(point.x + 30, point.y, { button: 'right' })
            await page.getByRole('menuitem', { name: /^Copy/ }).click()
            await expect.poll(copied).toBe('copy-first  inner  \n\ncopy-last\n')
            if (process.platform !== 'darwin') {
              await app.evaluate(({ clipboard }) => clipboard.writeText('before native copy'))
              await select()
              await app.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows()[0]?.webContents.copy()
              )
              await expect.poll(copied).toBe('copy-first  inner  \n\ncopy-last\n')
            }
            await expect(start).toContainText('copy-first')
          } finally {
            await restoreClipboard()
          }
        },
        { userDataDir: userData }
      )
    } finally {
      await cleanup()
    }
  }
)

/** Calls `window.desktop.<call>` in the page and returns main's refusal ('accepted' if none). */
function refusal(page: Page, call: string): Promise<string> {
  return page.evaluate<string>(
    `window.desktop.${call}.then(() => 'accepted', (error) => String(error))`
  )
}

/** Closes every terminal tab from the strip's menu, as a person would, and waits for none to be left. */
async function closeAllTerminals(page: Page): Promise<void> {
  const tabs = page.getByRole('tablist', { name: 'Terminals' }).getByRole('tab')
  const count = await tabs.count()
  if (count > 0) {
    await tabs.first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^Close All Tabs/ }).click()
    if (count > 1)
      await page
        .getByRole('alertdialog', { name: `Close ${count} terminals?` })
        .getByRole('button', { name: 'Close', exact: true })
        .click()
  }
  await expect(tabs).toHaveCount(0)
}

// These share one app on one project, as one launch each would leave it: each test starts with no
// terminal open, and every terminal it opened is closed after it.
test.describe.serial('terminals in one app', () => {
  let launched: (LaunchedApp & { project: string; cleanup: () => Promise<void> }) | undefined
  const shared = () => {
    if (!launched) throw new Error('The shared app did not launch')
    return launched
  }
  test.beforeAll(async () => {
    const { userData, project, cleanup } = await seedProject()
    try {
      launched = { ...(await launchApp({ userDataDir: userData })), project, cleanup }
    } catch (error) {
      await cleanup()
      throw error
    }
  })
  test.afterEach(async () => {
    if (launched) await closeAllTerminals(launched.page)
  })
  test.afterAll(async () => {
    try {
      await launched?.close()
    } finally {
      await launched?.cleanup()
    }
  })

  test("Rearrange Panes drags a pane to another pane's edge and keeps its shell", async () => {
    const { page } = shared()
    await openProjectTerminal(page)
    const leftPid = await panePid(panes(page).first())
    await page.getByRole('button', { name: 'Split Right' }).click()
    const rightPid = await panePid(panes(page).last())
    // A prompt too short to wrap: bash redraws a wrapped one over the last output when it learns the new size.
    await run(page, panes(page).last(), "PS1='$ '")

    // The right pane onto the top half of the left one: a column, the moved pane on top.
    await rearrangePanes(page)
    await dragPane(page, panes(page).last(), panes(page).first(), { x: 0.5, y: 0.1 })
    await expect(page.locator('.pane-drop-highlight')).toHaveAttribute('data-zone', 'top')
    await saveScreenshot(page, 'terminal-rearrange-drag')
    await page.mouse.up()
    await expect(page.getByTestId('pane-rearrange-handle')).toHaveCount(0)
    await expect(panes(page).first()).toHaveAttribute('data-pid', String(rightPid))
    await expect(panes(page).last()).toHaveAttribute('data-pid', String(leftPid))
    const top = await panes(page).first().boundingBox()
    const bottom = await panes(page).last().boundingBox()
    if (!top || !bottom) throw new Error('a pane is not on screen')
    expect(top.y + top.height).toBeLessThanOrEqual(bottom.y + 1)
    expect(top.x).toBe(bottom.x)
    expect([leftPid, rightPid].every(isRunning)).toBe(true)
    await run(page, panes(page).first(), 'echo still-$((40 + 2))')
    await expect(screenText(panes(page).first())).toContainText('still-42')

    // The bottom pane onto the bottom half of the top one changes nothing, and ends the mode.
    await rearrangePanes(page)
    await dragPane(page, panes(page).last(), panes(page).first(), { x: 0.5, y: 0.9 })
    await expect(page.locator('.pane-drop-highlight')).toBeHidden()
    await page.mouse.up()
    await expect(page.getByTestId('pane-rearrange-handle')).toHaveCount(0)
    await expect(panes(page).first()).toHaveAttribute('data-pid', String(rightPid))

    await rearrangePanes(page)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('pane-rearrange-handle')).toHaveCount(0)
  })

  test('Find in Terminal searches the scrollback and gives the keys back on Escape', async () => {
    const { page } = shared()
    await openProjectTerminal(page)
    const pane = panes(page)
    await panePid(pane)
    // The typed command reads `nee""dle`, so only the output holds the word.
    await run(page, pane, 'echo nee""dle-a; echo NEE""DLE-b; echo nee""dles')
    await expect(screenText(pane)).toContainText('needles')

    await page.keyboard.press('ControlOrMeta+F')
    const findInput = pane.getByRole('textbox', { name: 'Find in terminal' })
    const results = pane.getByTestId('terminal-find-results')
    await expect(findInput).toBeFocused()
    await page.keyboard.type('needle')
    await expect(results).toHaveText('1 of 3')
    await page.keyboard.press('Enter')
    await expect(results).toHaveText('2 of 3')
    await page.keyboard.press('Shift+Enter')
    await expect(results).toHaveText('1 of 3')
    await saveScreenshot(page, 'terminal-find')

    await pane.getByRole('button', { name: 'Match Case' }).click()
    await expect(results).toHaveText('1 of 2')
    await pane.getByRole('button', { name: 'Words' }).click()
    await expect(results).toHaveText('1 of 1')
    await pane.getByRole('button', { name: 'Regex' }).click()
    await findInput.fill('needle-[b-z]')
    await expect(results).toHaveText('No results')
    await pane.getByRole('button', { name: 'Match Case' }).click()
    await expect(results).toHaveText('1 of 1')
    await findInput.fill('needle-[')
    await expect(results).toHaveText('Invalid regex')

    // Pressed again from the terminal, the open bar takes the keys back with its text selected.
    await pane.click()
    await expect(findInput).not.toBeFocused()
    await page.keyboard.press('ControlOrMeta+F')
    await expect(findInput).toBeFocused()
    await page.keyboard.type('NEEDLE')
    await expect(findInput).toHaveValue('NEEDLE')

    await page.keyboard.press('Escape')
    await expect(findInput).toHaveCount(0)
    await page.keyboard.type('echo back-in-$((40 + 2))')
    await page.keyboard.press('Enter')
    await expect(screenText(pane)).toContainText('back-in-42')
  })

  test('Toggle Pane Zoom fills the tab with one pane and restores the splits as they were', async () => {
    const { page } = shared()
    await openProjectTerminal(page)
    const leftPid = await panePid(panes(page).first())
    // A lone pane has nothing to zoom over.
    await expect(panes(page).getByRole('button', { name: 'Zoom pane' })).toBeHidden()
    await page.getByRole('button', { name: 'Split Right' }).click()
    const rightPid = await panePid(panes(page).last())
    const divider = page.getByRole('separator', { name: 'Resize panes left and right' })
    await divider.focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    const split = await Promise.all([
      panes(page).first().boundingBox(),
      panes(page).last().boundingBox()
    ])
    const area = await page.getByTestId('terminal-tab-panel').boundingBox()

    // The key zooms the active (right) pane; its neighbour's shell keeps running, hidden.
    await run(page, panes(page).last(), 'echo zoomed-$((40 + 2))')
    await page.keyboard.press('ControlOrMeta+Shift+Enter')
    await expect(panes(page).first()).toBeHidden()
    expect(await panes(page).last().boundingBox()).toEqual(area)
    const unzoom = panes(page).last().getByRole('button', { name: 'Unzoom pane' })
    await expect(unzoom).toBeVisible()
    await expect(unzoom).toHaveAttribute('aria-pressed', 'true')
    await saveScreenshot(page, 'terminal-zoomed')
    expect([leftPid, rightPid].every(isRunning)).toBe(true)

    await unzoom.click()
    await expect(panes(page).first()).toBeVisible()
    expect(
      await Promise.all([panes(page).first().boundingBox(), panes(page).last().boundingBox()])
    ).toEqual(split)

    // From the context menu, then the pane's own button; neither zoom survives a layout change.
    await panes(page).last().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Zoom Pane' }).click()
    await expect(panes(page).first()).toBeHidden()
    await page.getByRole('button', { name: 'Split Down' }).click()
    await expect(panes(page)).toHaveCount(3)
    for (const index of [0, 1, 2]) await expect(panes(page).nth(index)).toBeVisible()

    // A pane whose neighbour is itself a split hides that whole split.
    await panes(page).first().click()
    await page.keyboard.press('ControlOrMeta+Shift+Enter')
    for (const index of [1, 2]) await expect(panes(page).nth(index)).toBeHidden()
    expect(await panes(page).first().boundingBox()).toEqual(area)
    await page.keyboard.press('ControlOrMeta+Shift+Enter')
    for (const index of [1, 2]) await expect(panes(page).nth(index)).toBeVisible()

    await panes(page).last().hover()
    await panes(page).last().getByRole('button', { name: 'Zoom pane' }).click()
    await expect(panes(page).first()).toBeHidden()
    await panes(page).last().getByRole('button', { name: 'Close pane' }).click()
    await expect(panes(page)).toHaveCount(2)
    for (const index of [0, 1]) await expect(panes(page).nth(index)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Unzoom pane' })).toHaveCount(0)
  })

  test('terminal tabs that overflow scroll with arrow buttons and keep the selected tab in view', async () => {
    const { page } = shared()
    await openProjectTerminal(page)
    const left = page.getByRole('button', { name: 'Scroll tabs left' })
    const right = page.getByRole('button', { name: 'Scroll tabs right' })
    await expect(left).toHaveCount(0)
    const tabs = page.getByRole('tab', { name: 'pty-project' })
    for (let count = 2; count <= 12; count++) {
      await page.getByRole('button', { name: 'New Terminal' }).click()
      await expect(tabs).toHaveCount(count)
    }
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.last()).toBeInViewport()
    await expect(tabs.first()).not.toBeInViewport()
    await expect(left).toBeEnabled()
    await expect(right).toBeDisabled()
    await saveScreenshot(page, 'terminal-tabs-overflow')

    await left.click()
    await expect(tabs.last()).not.toBeInViewport()
    await expect(right).toBeEnabled()

    await page.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Shift+BracketRight' : 'Control+PageDown'
    )
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.first()).toBeInViewport()
    await expect(left).toBeDisabled()

    // The strip is one tab stop: the arrows, Home and End move focus along it, wrapping round.
    await tabs.first().focus()
    await page.keyboard.press('End')
    await expect(tabs.last()).toBeFocused()
    await expect(tabs.last()).toBeInViewport()
    await page.keyboard.press('ArrowRight')
    await expect(tabs.first()).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(tabs.last()).toBeFocused()
    await page.keyboard.press('Home')
    await expect(tabs.first()).toBeFocused()
    await expect(tabs.nth(1)).toHaveAttribute('tabindex', '-1')
    // Moving focus doesn't select; Enter does.
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')

    // A middle click closes a tab, as in browsers.
    await tabs.last().click({ button: 'middle' })
    await expect(tabs).toHaveCount(11)
  })

  test('terminal tab upper edge and icon activate it, with shortcuts visible on hover', async () => {
    const { page } = shared()
    await openProjectTerminal(page)
    await page.getByRole('button', { name: 'New Terminal' }).click()
    const tabs = page.getByRole('tab', { name: 'pty-project' })
    await expect(tabs).toHaveCount(2)
    const first = tabs.first()
    const second = tabs.last()
    await expect(second).toHaveAttribute('aria-selected', 'true')
    const bounds = await first.locator('..').boundingBox()
    if (!bounds) throw new Error('Terminal tab is not rendered')
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + 2)
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await second.locator('svg').click()
    await expect(second).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('button', { name: 'Close pty-project' }).last().hover()
    await second.hover()
    const tooltip = page.getByRole('tooltip')
    await expect(tooltip).toContainText(process.platform === 'darwin' ? '⇧⌘[' : 'Ctrl+PageUp')
    await expect(tooltip).toContainText(process.platform === 'darwin' ? '⇧⌘]' : 'Ctrl+PageDown')
    await saveScreenshot(page, 'terminal-tab-shortcuts')

    await second.locator('svg').click()
    await page.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Shift+BracketRight' : 'Control+PageDown'
    )
    await expect(first).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press(
      process.platform === 'darwin' ? 'Meta+Shift+BracketLeft' : 'Control+PageUp'
    )
    await expect(second).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tabpanel').locator('textarea')).toBeFocused()
  })

  test('main refuses terminal requests it cannot trust', async () => {
    const { page } = shared()
    expect(
      await refusal(page, "spawnTerminal({ cwd: '/no/such/hatfield/folder', cols: 80, rows: 24 })")
    ).toContain("doesn't exist")
    expect(await refusal(page, "spawnTerminal({ cwd: 'relative', cols: 80, rows: 24 })")).toContain(
      'absolute path'
    )
    expect(await refusal(page, 'spawnTerminal({ cols: 0, rows: 24 })')).toContain(
      'Invalid terminal request'
    )
    expect(await refusal(page, 'spawnTerminal({ cols: 80, rows: 2.5 })')).toContain(
      'Invalid terminal request'
    )
    expect(await refusal(page, "writeTerminal('../etc', 'x')")).toContain('Invalid terminal input')
    expect(await refusal(page, "openWebLink('file:///etc/passwd')")).toContain(
      'Only http and https'
    )
  })

  test('an OSC 8 link uses the trusted link handler only with a modifier', async () => {
    test.skip(isWindows, 'The fixture uses a POSIX shell')
    const { page, project } = shared()
    const label = 'Open sample reference'
    const url = `https://example.invalid/${'x'.repeat(2048)}`
    await writeFile(
      join(project, 'osc-link.sh'),
      `printf '\\033]8;;${url}\\033\\\\${label}\\033]8;;\\033\\\\\\n'\n`
    )
    await openProjectTerminal(page)
    const pane = panes(page).first()
    await panePid(pane)
    await run(page, pane, 'sh ./osc-link.sh')
    const link = screenText(pane).getByText(label, { exact: true })
    const notice = page.getByRole('alert', {
      name: 'Could not open terminal link',
      exact: true
    })
    await expect(link).toBeVisible()
    // Its row's box, not its span's: xterm replaces a row's spans on every redraw, keeping the row.
    // The row draws its spaces as no-break spaces.
    const bounds = await screenText(pane)
      .locator(':scope > div')
      .filter({ hasText: new RegExp(`^\\s*${label.replaceAll(' ', '\\s')}\\s*$`) })
      .boundingBox()
    if (!bounds) throw new Error('The rendered link has no bounds')
    const x = bounds.x + 10
    const y = bounds.y + bounds.height / 2
    await page.mouse.move(x, y)
    await page.mouse.click(x, y)
    await expect(notice).toHaveCount(0)
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(modifier)
    await page.mouse.click(x, y)
    await page.keyboard.up(modifier)
    await expect(notice).toContainText('Only http and https links can be opened.')
  })
})
