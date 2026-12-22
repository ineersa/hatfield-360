import { expect, test, type Page } from '@playwright/test'
import { copyFile, cp, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { settingsWritten } from './settings-file'
import { seedWorkspace } from './workspace-seed'

const fixtures = resolve(__dirname, '..', 'fixtures', 'acp')
/** Hatfield's recorded options: its default model's, then those of the model switched to. */
const HATFIELD_OPTIONS = join(fixtures, 'hatfield', 'commit-message-options.jsonl')
/** The model the recording switches to: it offers only three efforts. */
const HATFIELD_MODEL = 'zai/glm-5.3-flash'

type App = Parameters<Parameters<typeof withApp>[0]>[0]

/**
 * The app with Hatfield as the chat agent, its choices answered from the recording, on the project
 * it was recorded in (none without `folder`). Claude Code is the launcher's, which no machine has.
 */
async function withChatSettings(
  settings: Record<string, unknown>,
  body: (app: App, page: Page, userData: string) => Promise<void>,
  { cassette = HATFIELD_OPTIONS, folder = true } = {}
): Promise<void> {
  const [dir, cleanProject] = await makeTempDir('chat-settings')
  const repo = join(await realpath(dir), 'repo')
  await cp(join(fixtures, 'repo'), repo, { recursive: true })
  const [userData, cleanUserData] = await seedWorkspace(
    folder ? [{ path: repo, kind: 'project' }] : []
  )
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      'terminal.gpuAcceleration': false,
      'chat.provider': 'hatfield',
      'chat.hatfield.model': HATFIELD_MODEL,
      'agents.hatfield': {
        executable: process.execPath,
        args: [join(fixtures, 'acp-replayer.mjs')],
        env: { HATFIELD_CHAT_CASSETTE: cassette }
      },
      ...settings
    })
  )
  try {
    await withApp((app, page) => body(app, page, userData), { userDataDir: userData })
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

/** The choices of the open dropdown, then closes it. */
async function expectChoices(page: Page, names: string[]): Promise<void> {
  await expect(page.getByRole('option')).toHaveText(names)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('option')).toHaveCount(0)
}

const CLAUDE_FAILED =
  "Claude Code's models couldn't be read. Check that it is installed and logged in (run claude in a terminal and use /login), and its launch profile."

test("the workspace chat's model and effort are chosen in Settings from what its agent offers, each agent keeping its own", async () => {
  await withChatSettings({}, async (app, page, userData) => {
    await findChatModel(page)
    await expect(model(page)).toHaveText(HATFIELD_MODEL)
    await expect(effort(page)).toHaveText('Hatfield default')
    await expect(defaults(page)).toContainText('new chats and GitHub Brief me')

    // By keyboard alone, from this model's own efforts.
    await effort(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('option')).toHaveText(['Hatfield default', 'low', 'high', 'max'])
    await expect(page.getByRole('option', { name: 'Hatfield default' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('option', { name: 'low' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(effort(page)).toHaveText('low')
    await saveScreenshot(page, 'chat-agent-settings-hatfield')

    // Hatfield's default is another model, with more efforts.
    await defaults(page).getByRole('button', { name: 'Reset Model' }).click()
    await expect(model(page)).toHaveText('Hatfield default')
    await effort(page).click()
    await expectChoices(page, [
      'Hatfield default',
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max'
    ])
    await model(page).click()
    await page.getByRole('option', { name: HATFIELD_MODEL }).click()
    await expect(model(page)).toHaveText(HATFIELD_MODEL)
    await effort(page).click()
    await expectChoices(page, ['Hatfield default', 'low', 'high', 'max'])

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(600, 400)
    })
    await effort(page).scrollIntoViewIfNeeded()
    await expect(model(page)).toBeInViewport({ ratio: 1 })
    await expect(effort(page)).toBeInViewport({ ratio: 1 })
    await saveScreenshot(page, 'chat-agent-settings-narrow')

    // Claude Code can't be read here: its own saved choices show, not Hatfield's.
    await provider(page, 'Claude Code').click()
    await expect(defaults(page).getByRole('alert')).toHaveText(CLAUDE_FAILED)
    await expect(model(page)).toHaveText('haiku')
    await expect(effort(page)).toHaveText('medium')
    await provider(page, 'Hatfield').click()
    await expect(model(page)).toHaveText(HATFIELD_MODEL)
    await expect(effort(page)).toHaveText('low')

    await page.getByRole('button', { name: 'Close Settings' }).click()
    await findChatModel(page)
    await expect(model(page)).toHaveText(HATFIELD_MODEL)
    await expect(effort(page)).toHaveText('low')
    await settingsWritten(page, 'terminal.gpuAcceleration', false)
    expect(JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))).toMatchObject({
      'chat.provider': 'hatfield',
      'chat.hatfield.model': HATFIELD_MODEL,
      'chat.hatfield.effort': 'low'
    })
  })
})

test('a saved effort the model lacks is kept and explained, and an agent turned off and on is asked again', async () => {
  await withChatSettings({ 'chat.hatfield.effort': 'medium' }, async (_app, page) => {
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
  })
})

test('a saved model the agent lacks is kept and explained, with no efforts of another model', async () => {
  await withChatSettings({ 'chat.hatfield.model': 'acme/retired' }, async (_app, page) => {
    await findChatModel(page)
    await expect(
      defaults(page).getByText(
        "Hatfield doesn't offer the model “acme/retired”, so Brief me won't run until you choose another model. New chats use the default."
      )
    ).toBeVisible()
    await expect(model(page)).toHaveText('acme/retired')
    await effort(page).click()
    await expectChoices(page, ['Hatfield default'])
  })
})

test('a saved model and effort shaped like credentials reach no window and are not asked about, and others can be chosen', async () => {
  // Made up, in the shapes of a GitHub token and an API key.
  const token = `ghp_${'A'.repeat(36)}`
  const key = `sk-${'b'.repeat(24)}`
  const unsafe = {
    'chat.model': token,
    'chat.effort': key,
    'chat.hatfield.model': `acme/${token}`,
    'chat.hatfield.effort': key
  }
  await withChatSettings(unsafe, async (_app, page, userData) => {
    const file = async (): Promise<unknown> =>
      JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))
    await findChatModel(page)
    await expect(defaults(page)).toContainText(
      'The saved model and reasoning effort look like credentials, so they aren’t shown.'
    )
    await expect(model(page)).toHaveText('Hidden')
    await expect(effort(page)).toHaveText('Hidden')

    // What main answers, pushes and refuses: none of it holds the ids.
    const sent = await page.evaluate(async (ids) => {
      const { desktop } = globalThis
      const answered = await desktop.getSettings()
      const pushed = new Promise((settle) => {
        desktop.subscribeSettings(settle)
      })
      await desktop.updateSetting('editor.gitBlame', true)
      const save = (id: string): Promise<string> =>
        desktop.updateSetting('chat.hatfield.model', id).then(
          () => 'saved',
          (error: unknown) => String(error)
        )
      return {
        views: JSON.stringify([answered, await pushed]),
        refusals: [await save(ids['chat.hatfield.model']), await save('(hidden)')]
      }
    }, unsafe)
    expect(sent.refusals[0]).toContain('looks like a credential')
    expect(sent.refusals[1]).toContain('must be a model or effort id')
    const seen = JSON.stringify(sent) + (await page.content())
    expect(seen).not.toContain(token)
    expect(seen).not.toContain(key)
    expect(await file()).toMatchObject(unsafe)

    // With the keys: the list grows as it scrolls up to the option, which can move it from under a click.
    await expect(model(page)).toBeEnabled()
    await model(page).press('Enter')
    await expect(page.getByRole('option', { name: 'Hidden' })).toBeFocused()
    await saveScreenshot(page, 'chat-agent-settings-hidden')
    await page.getByRole('option', { name: HATFIELD_MODEL }).press('Enter')
    await expect(model(page)).toHaveText(HATFIELD_MODEL)
    await expect(defaults(page)).toContainText(
      'The saved reasoning effort looks like a credential, so it isn’t shown.'
    )
    await effort(page).click()
    await page.getByRole('option', { name: 'high' }).click()
    await expect(effort(page)).toHaveText('high')
    await expect(defaults(page).getByText('credential')).toHaveCount(0)
    await settingsWritten(page, 'chat.hatfield.effort', 'high')
    expect(await file()).toMatchObject({
      ...unsafe,
      'chat.hatfield.model': HATFIELD_MODEL,
      'chat.hatfield.effort': 'high'
    })
  })
})

test("an agent whose choices can't be read says so in fixed words, and Try again reads them", async () => {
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
          "Hatfield's models couldn't be read. Check that it is installed and up to date, and its launch profile."
        )
        await expect(model(page)).toHaveText(HATFIELD_MODEL)
        await saveScreenshot(page, 'chat-agent-settings-failed')
        await copyFile(HATFIELD_OPTIONS, cassette)
        await defaults(page).getByRole('button', { name: 'Try again' }).click()
        await expect(defaults(page).getByRole('button', { name: 'Try again' })).toHaveCount(0)
        await effort(page).click()
        await expectChoices(page, ['Hatfield default', 'low', 'high', 'max'])
      },
      { cassette }
    )
  } finally {
    await clean()
  }
})

test('an agent whose launch arguments could change the session is not asked, and none is without a folder', async () => {
  await withChatSettings(
    {
      'chat.provider': 'claude',
      'agents.claude': { executable: process.execPath, args: ['--made-up-argument'] }
    },
    async (_app, page) => {
      await findChatModel(page)
      const reason = defaults(page).getByRole('alert')
      await expect(reason).toHaveText("Add a folder to the workspace to read Claude Code's models.")
    },
    { folder: false }
  )
  await withChatSettings(
    {
      'chat.provider': 'claude',
      'agents.claude': { executable: process.execPath, args: ['--made-up-argument'] }
    },
    async (_app, page) => {
      await findChatModel(page)
      const reason = defaults(page).getByRole('alert')
      await expect(reason).toContainText(
        "Claude Code's models are listed only for a launch profile without arguments"
      )
      await expect(reason).not.toContainText('--made-up-argument')
      await saveScreenshot(page, 'chat-agent-settings-arguments')
    }
  )
  await withChatSettings(
    {
      'agents.hatfield': { executable: process.execPath, args: ['--prompt=made up'] }
    },
    async (_app, page) => {
      await findChatModel(page)
      const reason = defaults(page).getByRole('alert')
      await expect(reason).toContainText(
        "Hatfield's models aren't listed for a launch profile whose arguments choose a prompt, conversation or folder"
      )
      await expect(reason).not.toContainText('made up')
    }
  )
})

test("the chat's and the commit messages' reads of one agent don't stop each other, and the chat's carries only ids and names", async () => {
  await withChatSettings({}, async (_app, page) => {
    const [commit, chat] = await page.evaluate(
      (chosen) =>
        Promise.all([
          globalThis.desktop.hatfieldCommitMessageOptions(chosen),
          globalThis.desktop.chatAgentChoices('hatfield', chosen)
        ]),
      HATFIELD_MODEL
    )
    expect(commit.ok).toBe(true)
    expect(chat).toEqual({
      ok: true,
      modelOffered: true,
      models: expect.arrayContaining([{ value: HATFIELD_MODEL, name: HATFIELD_MODEL }]) as unknown,
      efforts: [
        { value: 'low', name: 'low' },
        { value: 'high', name: 'high' },
        { value: 'max', name: 'max' }
      ]
    })
  })
})
