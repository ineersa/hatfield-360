import { expect, test, type Page } from '@playwright/test'
import { copyFile, cp, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { settingsWritten } from './settings-file'
import { seedWorkspace } from './workspace-seed'

const fixtures = resolve(__dirname, '..', 'fixtures', 'acp')
const CLAUDE_OPTIONS = join(fixtures, 'chat-options.jsonl')
const HATFIELD_OPTIONS = join(fixtures, 'hatfield', 'commit-message-options.jsonl')
/** The model the Hatfield recording switches to: it offers only three efforts. */
const HATFIELD_MODEL = 'zai/glm-5.3-flash'

type App = Parameters<Parameters<typeof withApp>[0]>[0]

/** The app on the cassettes' project, with both agents' options answered from their recordings. */
async function withChatSettings(
  settings: Record<string, unknown>,
  body: (app: App, page: Page, userData: string) => Promise<void>,
  claudeCassette = CLAUDE_OPTIONS
): Promise<void> {
  const [dir, cleanProject] = await makeTempDir('chat-settings')
  const repo = join(await realpath(dir), 'repo')
  await cp(join(fixtures, 'repo'), repo, { recursive: true })
  const [userData, cleanUserData] = await seedWorkspace([{ path: repo, kind: 'project' }])
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      'terminal.gpuAcceleration': false,
      'chat.hatfield.model': HATFIELD_MODEL,
      'agents.hatfield': {
        executable: process.execPath,
        args: [join(fixtures, 'acp-replayer.mjs')],
        env: { HATFIELD_CHAT_CASSETTE: HATFIELD_OPTIONS }
      },
      ...settings
    })
  )
  try {
    await withApp((app, page) => body(app, page, userData), {
      userDataDir: userData,
      env: { HATFIELD_CHAT_CASSETTE: claudeCassette }
    })
  } finally {
    await cleanUserData()
    await cleanProject()
  }
}

const defaults = (page: Page) => page.getByRole('region', { name: 'Agent defaults' })
const model = (page: Page) => defaults(page).getByRole('combobox', { name: 'Model' })
const effort = (page: Page) => defaults(page).getByRole('combobox', { name: 'Reasoning effort' })
const provider = (page: Page, name: string) =>
  defaults(page).getByRole('radiogroup', { name: 'Workspace chat agent' }).getByText(name)

/** Opens Settings and finds the chat agent's model by searching for it. */
async function findChatModel(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('brief me model')
  await expect(model(page)).toBeVisible()
}

test("the workspace chat's model and effort are chosen in Settings from what its agent offers, each agent keeping its own", async () => {
  await withChatSettings({}, async (app, page, userData) => {
    await findChatModel(page)
    await expect(model(page)).toHaveText('Haiku 5.5')
    await expect(effort(page)).toHaveText('Medium')
    await expect(defaults(page)).toContainText('new chats and GitHub Brief me')

    // By keyboard alone: from the model to the effort, past the model's hidden reset.
    await model(page).focus()
    await page.keyboard.press('Tab')
    await expect(effort(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('option')).toHaveText([
      'Default',
      'Low',
      'Medium',
      'High',
      'Xhigh',
      'Max'
    ])
    await expect(page.getByRole('option', { name: 'Medium' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('option', { name: 'High', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(effort(page)).toHaveText('High')

    await model(page).click()
    await page.getByRole('option', { name: 'Opus 5.5' }).click()
    await expect(model(page)).toHaveText('Opus 5.5')
    await saveScreenshot(page, 'chat-agent-settings-claude')

    await provider(page, 'Hatfield').click()
    await expect(model(page)).toHaveText(HATFIELD_MODEL)
    await expect(effort(page)).toHaveText('Hatfield default')
    // Says so from the switch on, until this agent's own efforts are listed.
    await expect(defaults(page).getByText('Reading Hatfield')).toHaveCount(0)
    await effort(page).click()
    await expect(page.getByRole('option')).toHaveText(['Hatfield default', 'low', 'high', 'max'])
    await page.getByRole('option', { name: 'max' }).click()
    await expect(effort(page)).toHaveText('max')

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(600, 400)
    })
    await effort(page).scrollIntoViewIfNeeded()
    await expect(model(page)).toBeInViewport({ ratio: 1 })
    await expect(effort(page)).toBeInViewport({ ratio: 1 })
    await saveScreenshot(page, 'chat-agent-settings-narrow')

    await provider(page, 'Claude Code').click()
    await expect(model(page)).toHaveText('Opus 5.5')
    await expect(effort(page)).toHaveText('High')
    await defaults(page).getByRole('button', { name: 'Reset Model' }).click()
    await expect(model(page)).toHaveText('Haiku 5.5')

    await page.getByRole('button', { name: 'Close Settings' }).click()
    await findChatModel(page)
    await expect(model(page)).toHaveText('Haiku 5.5')
    await expect(effort(page)).toHaveText('High')
    await settingsWritten(page, 'terminal.gpuAcceleration', false)
    const saved: unknown = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))
    expect(saved).toMatchObject({
      'chat.effort': 'high',
      'chat.hatfield.model': HATFIELD_MODEL,
      'chat.hatfield.effort': 'max'
    })
    // Back at their defaults, these are no longer written.
    expect(saved).not.toHaveProperty(['chat.provider'])
    expect(saved).not.toHaveProperty(['chat.model'])
  })
})

test('a saved model or effort the agent lacks is kept and explained, and an agent turned off and on is asked again', async () => {
  await withChatSettings(
    {
      'chat.provider': 'hatfield',
      'chat.hatfield.effort': 'medium',
      'chat.model': 'retired-model'
    },
    async (_app, page) => {
      await findChatModel(page)
      const kept = defaults(page).getByText(
        "This model doesn't offer the reasoning effort “medium”, so Brief me won't run until you choose another effort. New chats use the default."
      )
      await expect(kept).toBeVisible()
      await expect(effort(page)).toHaveText('medium')
      await saveScreenshot(page, 'chat-agent-settings-effort-gone')

      await page.getByRole('searchbox', { name: 'Search settings' }).fill('')
      const trigger = await model(page).elementHandle()
      const use = page.getByRole('checkbox', { name: 'Use Hatfield' })
      await use.uncheck()
      await expect(defaults(page).getByRole('alert')).toContainText('Hatfield is turned off')
      await expect(kept).toHaveCount(0)
      await expect(model(page)).toHaveText(HATFIELD_MODEL)
      await use.check()
      await model(page).scrollIntoViewIfNeeded()
      await expect(kept).toBeVisible()
      // Still the same picker: rebuilding it would close its open list and drop the focus.
      expect(await trigger?.isVisible()).toBe(true)

      await provider(page, 'Claude Code').click()
      await expect(
        defaults(page).getByText(
          "Claude Code doesn't offer the model “retired-model”, so Brief me won't run until you choose another model. New chats use it if your own Claude Code settings offer it, else the default."
        )
      ).toBeVisible()
      await expect(model(page)).toHaveText('retired-model')
    }
  )
})

test("an agent whose options can't be read says so in fixed words, and Try again reads them", async () => {
  const [dir, clean] = await makeTempDir('late-cassette')
  const cassette = join(dir, 'options.jsonl')
  try {
    await withChatSettings(
      {},
      async (_app, page) => {
        await findChatModel(page)
        const failure = defaults(page).getByRole('alert')
        // Not what the agent printed, which names the missing file.
        await expect(failure).toHaveText(
          "Claude Code's models couldn't be read. Check that it is installed and logged in (run claude in a terminal and use /login), and its launch profile."
        )
        // The saved choice still shows, as it is saved.
        await expect(model(page)).toHaveText('haiku')
        await saveScreenshot(page, 'chat-agent-settings-failed')
        await copyFile(CLAUDE_OPTIONS, cassette)
        await defaults(page).getByRole('button', { name: 'Try again' }).click()
        await expect(model(page)).toHaveText('Haiku 5.5')
        await expect(failure).toHaveCount(0)
      },
      cassette
    )
  } finally {
    await clean()
  }
})

test("the chat's and the commit messages' reads of one agent don't stop each other", async () => {
  await withChatSettings({}, async (_app, page) => {
    const read = await page.evaluate(async (chosen) => {
      const [commit, chat] = await Promise.all([
        globalThis.desktop.hatfieldCommitMessageOptions(chosen),
        globalThis.desktop.chatAgentOptions('hatfield', chosen)
      ])
      return [commit.ok, chat.ok]
    }, HATFIELD_MODEL)
    expect(read).toEqual([true, true])
  })
})
