import { expect, test, type Locator, type Page } from '@playwright/test'
import { cp, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { editor, lines, tab } from './editor-page'
import { git, makeRepo } from './git-repository'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const fixtures = resolve(__dirname, '..', 'fixtures', 'acp')

/** What the links cassette sends, as scripts/record-chat-cassettes.ts recorded it. */
const linksPrompt = (repo: string): string =>
  [
    'Without using any tools, reply with exactly this text and nothing else:',
    '',
    `The greeting is in src/greeting.js:2:10 and is called from __src/main.js:1, 3__; the readme is **README.md**, see also \`src/greeting.js#L2-L3\` and [its last line](<${repo}/src/greeting.js#L3>). There is no src/missing.js:4.`
  ].join('\n')

const panel = (page: Page) => page.getByRole('complementary', { name: 'Chat panel' })

/** A config picker in the chat, by its label: Mode, Model or Effort. */
const picker = (chat: Locator, label: string) =>
  chat.getByRole('combobox', { name: label, exact: true })

/** Toggle Chat's key, from wherever the keys are. */
async function toggleChatKey(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Shift+KeyL')
}

/** New Chat's key, from wherever the keys are. */
async function newChatKey(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Alt+Shift+KeyL')
}

/** Switches the window to a workspace of its Recent list. */
const openWorkspace = (page: Page, kind: 'default' | 'workspace', path: string) =>
  page.evaluate((target) => globalThis.desktop.openRecent(target), { kind, path })

/** A copy of the project the cassettes were recorded in, as the workspace's only folder. */
async function recordedProject(): Promise<[string, string, () => Promise<void>]> {
  const [dir, cleanProject] = await makeTempDir('chat')
  const repo = join(await realpath(dir), 'repo')
  await cp(join(fixtures, 'repo'), repo, { recursive: true })
  const [userData, cleanUserData] = await seedWorkspace([{ path: repo, kind: 'folder' }])
  return [
    repo,
    userData,
    async () => {
      await cleanUserData()
      await cleanProject()
    }
  ]
}

const replaying = (cassette: string) => ({
  HATFIELD_CHAT_AGENT_SCRIPT: join(fixtures, 'acp-replayer.mjs'),
  HATFIELD_CHAT_CASSETTE: join(fixtures, `${cassette}.jsonl`)
})

/**
 * The answer cassette as replayed with one more workspace folder beside the chat's, which the chat
 * passes as an additional directory: written into `dir`, it takes any one folder there.
 */
async function replayingAnswerBesideAFolder(dir: string): Promise<Record<string, string>> {
  const recorded = await readFile(join(fixtures, 'answer.jsonl'), 'utf8')
  const none = '"additionalDirectories":[]'
  if (recorded.split(none).length !== 2) throw new Error(`answer.jsonl has no single ${none}`)
  const cassette = join(dir, 'answer-beside-a-folder.jsonl')
  await writeFile(cassette, recorded.replace(none, '"additionalDirectories":["<id:99>"]'))
  return { ...replaying('answer'), HATFIELD_CHAT_CASSETTE: cassette }
}

const question =
  'Where is the greeting implemented? Reply in one sentence with a path:line reference.'

test('Ctrl/Cmd+Shift+L opens a chat on Haiku whose answer links to the code it found, and hides it without ending it', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await toggleChatKey(page)
        const chat = panel(page)
        await expect(chat).toBeVisible()
        // The chat starts on the cheap defaults, in auto mode.
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await expect(picker(chat, 'Effort')).toHaveText('Medium')
        await expect(picker(chat, 'Mode')).toHaveText('Auto')
        // One folder without worktrees: nothing to pick.
        await expect(picker(chat, 'Folder')).toHaveCount(0)

        const message = chat.getByRole('textbox', { name: 'Message' })
        await expect(message).toBeFocused()
        await message.pressSequentially('one')
        await message.press('Control+KeyJ')
        await message.pressSequentially('two')
        await expect(message).toHaveValue('one\ntwo')
        await message.fill(question)
        await message.press('Enter')
        await expect(chat.getByLabel('Your message')).toContainText('Where is the greeting')
        const reply = chat.getByLabel("Claude's reply")
        await expect(reply).toContainText('src/main.js:3 prints it')
        await expect(chat.getByRole('group', { name: /^Tool: / })).toContainText('Completed')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
        await saveScreenshot(page, 'chat-answer')

        // The reference opens the file at its line.
        await reply.getByRole('button', { name: 'src/greeting.js:2' }).click()
        await expect(tab(page, 'greeting.js')).toBeVisible()
        await expect(editor(page).locator('.line-numbers.active-line-number')).toHaveText('2')

        // The key again, from the editor, gives the chat the keys and keeps its conversation.
        const editorKeys = editor(page).getByRole('textbox')
        await editor(page).locator('.view-lines').click()
        await expect(editorKeys).toBeFocused()
        await toggleChatKey(page)
        await expect(message).toBeFocused()
        await expect(reply).toContainText('src/main.js:3 prints it')
        // Pressed in the chat, it hides it and gives the keys back, even after a picker had them;
        // shown again, the draft is there.
        await picker(chat, 'Effort').click()
        await page.getByRole('option', { name: 'Medium' }).click()
        await expect(picker(chat, 'Effort')).toBeFocused()
        await message.fill('a draft')
        await toggleChatKey(page)
        await expect(chat).toBeHidden()
        await expect(editorKeys).toBeFocused()
        await toggleChatKey(page)
        await expect(chat).toBeVisible()
        await expect(message).toBeFocused()
        await expect(message).toHaveValue('a draft')
        await expect(reply).toContainText('src/main.js:3 prints it')

        // New Chat starts over in a fresh session, from wherever the keys are.
        await editor(page).locator('.view-lines').click()
        await newChatKey(page)
        await expect(chat.getByLabel("Claude's reply")).toHaveCount(0)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await expect(message).toBeFocused()
        await expect(message).toHaveValue('')

        // The Chat button under the notifications bell shows the panel is open, and hides it; the chat goes on.
        const chatButton = page
          .getByRole('navigation', { name: 'Tool windows' })
          .getByRole('button', { name: 'Chat' })
        await expect(chatButton).toHaveAttribute('aria-pressed', 'true')
        await message.fill('kept')
        await chatButton.click()
        await expect(chat).toBeHidden()
        await expect(chatButton).toHaveAttribute('aria-pressed', 'false')
        await chatButton.click()
        await expect(chat).toBeVisible()
        await expect(message).toHaveValue('kept')

        // Close Chat only hides it too: opened again, the same conversation and draft are there.
        await message.fill(question)
        await message.press('Enter')
        await expect(reply).toContainText('src/main.js:3 prints it')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
        await message.fill('still here')
        await chat.getByRole('button', { name: 'Close Chat' }).click()
        await expect(chat).toBeHidden()
        await expect(chatButton).toHaveAttribute('aria-pressed', 'false')
        await chatButton.click()
        await expect(reply).toContainText('src/main.js:3 prints it')
        await expect(message).toHaveValue('still here')
      },
      { userDataDir: userData, env: replaying('answer') }
    )
  } finally {
    await cleanup()
  }
})

test('a chat that could not start is started again when the panel is reopened', async () => {
  const [dir, cleanProject] = await makeTempDir('chat')
  const repo = join(await realpath(dir), 'repo')
  await cp(join(fixtures, 'repo'), repo, { recursive: true })
  const [userData, cleanUserData] = await seedWorkspace([])
  try {
    await withApp(
      async (app, page) => {
        await expect(page.getByText('No folders in this workspace yet.')).toBeVisible()
        await toggleChatKey(page)
        const chat = panel(page)
        await expect(chat.getByRole('alert')).toContainText('Add a folder to the workspace')
        await chat.getByRole('button', { name: 'Close Chat' }).click()
        await expect(chat).toBeHidden()

        // The OS folder picker can't be driven by Playwright: answer it, as workspace.spec.ts does.
        await app.evaluate(({ dialog }, folder) => {
          dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] })
        }, repo)
        await page.getByRole('button', { name: 'Open Folder', exact: true }).click()
        await expect(page.getByText('No folders in this workspace yet.')).toHaveCount(0)
        await toggleChatKey(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await expect(chat.getByRole('alert')).toHaveCount(0)
        await expect(chat.getByRole('textbox', { name: 'Message' })).toBeFocused()
      },
      { userDataDir: userData, env: replaying('answer') }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})

test('a closed chat comes back in its own workspace, and another workspace starts a new one', async () => {
  const [repo, userData, cleanup] = await recordedProject()
  const second = join(userData, 'workspaces', 'second.hatfield-workspace')
  const document = { version: 1, folders: [{ path: repo, kind: 'folder' }] }
  await writeFile(second, JSON.stringify(document))
  try {
    await withApp(
      async (_app, page) => {
        await expect(page).toHaveTitle('Default Workspace — Hatfield 360')
        await toggleChatKey(page)
        const chat = panel(page)
        const reply = chat.getByLabel("Claude's reply")
        const message = chat.getByRole('textbox', { name: 'Message' })
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await message.fill(question)
        await message.press('Enter')
        await expect(reply).toContainText('src/main.js:3 prints it')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
        await chat.getByRole('button', { name: 'Close Chat' }).click()

        await openWorkspace(page, 'workspace', second)
        await expect(page).toHaveTitle('second — Hatfield 360')
        await openWorkspace(
          page,
          'default',
          join(userData, 'workspaces', 'default.hatfield-workspace')
        )
        await expect(page).toHaveTitle('Default Workspace — Hatfield 360')
        await toggleChatKey(page)
        await expect(reply).toContainText('src/main.js:3 prints it')
        await chat.getByRole('button', { name: 'Close Chat' }).click()

        await openWorkspace(page, 'workspace', second)
        await expect(page).toHaveTitle('second — Hatfield 360')
        await toggleChatKey(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await expect(message).toBeFocused()
        await expect(reply).toHaveCount(0)
      },
      { userDataDir: userData, env: replaying('answer') }
    )
  } finally {
    await cleanup()
  }
})

test('Notifications covers the chat without ending it, and the chat comes back in its place', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        const stripe = page.getByRole('navigation', { name: 'Tool windows' })
        const chatButton = stripe.getByRole('button', { name: 'Chat' })
        const bell = stripe.getByRole('button', { name: /^Notifications/ })
        const notifications = page.getByRole('complementary', { name: 'Notifications panel' })
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        const message = chat.getByRole('textbox', { name: 'Message' })
        await message.fill('a draft')

        await bell.click()
        await expect(notifications).toBeVisible()
        await expect(chat).toBeHidden()
        await expect(chatButton).toHaveAttribute('aria-pressed', 'false')
        await saveScreenshot(page, 'chat-behind-notifications')

        // The Chat button brings the same chat back, draft and all, and closes the notifications.
        await chatButton.click()
        await expect(notifications).toHaveCount(0)
        await expect(chat).toBeVisible()
        await expect(message).toHaveValue('a draft')

        // So does Toggle Chat, giving it the keys.
        await bell.click()
        await expect(chat).toBeHidden()
        await toggleChatKey(page)
        await expect(notifications).toHaveCount(0)
        await expect(message).toBeFocused()
        await expect(message).toHaveValue('a draft')

        // New Chat closes the notifications too.
        await bell.click()
        await expect(chat).toBeHidden()
        await newChatKey(page)
        await expect(notifications).toHaveCount(0)
        await expect(chat).toBeVisible()
      },
      { userDataDir: userData, env: replaying('answer') }
    )
  } finally {
    await cleanup()
  }
})

test('every file a reply names opens the editor at its line, and a missing one stays text', async () => {
  const [repo, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        const message = chat.getByRole('textbox', { name: 'Message' })
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await message.fill(linksPrompt(repo))
        await message.press('Enter')
        const reply = chat.getByLabel("Claude's reply")
        await expect(reply).toContainText('There is no src/missing.js:4.')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
        const link = (name: string) => reply.getByRole('button', { name, exact: true })
        await expect(link('README.md')).toBeVisible()
        await saveScreenshot(page, 'chat-links')
        // Resolved together: once one is a link, a path that isn't in the workspace never becomes one.
        await expect(link('src/missing.js:4')).toHaveCount(0)

        // The status bar's caret, `line:column`, says where each link put the editor.
        const caret = page.getByRole('status', { name: 'Caret position' })
        await link('src/greeting.js:2:10').click()
        await expect(tab(page, 'greeting.js')).toBeVisible()
        await expect(caret).toHaveText('2:10')

        await link('src/main.js:1, 3').click()
        await expect(tab(page, 'main.js')).toHaveAttribute('aria-selected', 'true')
        await expect(caret).toHaveText('1:1')

        await link('src/greeting.js#L2-L3').click()
        await expect(tab(page, 'greeting.js')).toHaveAttribute('aria-selected', 'true')
        await expect(caret).toHaveText('2:1')

        await link('README.md').click()
        await expect(tab(page, 'README.md')).toHaveAttribute('aria-selected', 'true')
        await expect(caret).toHaveText('1:1')

        // A Markdown link to an absolute path in the project opens it too.
        await reply.getByRole('link', { name: 'its last line' }).click()
        await expect(tab(page, 'greeting.js')).toHaveAttribute('aria-selected', 'true')
        await expect(caret).toHaveText('3:1')
      },
      { userDataDir: userData, env: replaying('links') }
    )
  } finally {
    await cleanup()
  }
})

test('an attached image goes with the message, and Claude reads it', async () => {
  const [repo, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await expect(chat.getByRole('button', { name: 'Attach Images' })).toBeVisible()
        const files = chat.getByLabel('Upload files')
        const attached = chat.getByLabel('Attached images')

        // Only images Claude reads are attached; the rest of a batch is named, not dropped silently.
        const image = join(fixtures, 'red-square.png')
        await files.setInputFiles([join(repo, 'README.md'), image])
        await expect(chat.getByRole('alert')).toHaveText(
          'Only PNG, JPEG, GIF and WebP images can be attached. Not attached: README.md.'
        )
        await expect(attached.getByRole('img')).toHaveCount(1)
        await expect(attached.getByRole('img', { name: 'red-square.png' })).toBeVisible()

        // An attached image can be taken off again before sending.
        await attached.getByRole('button', { name: 'Remove red-square.png' }).click()
        await expect(attached).toHaveCount(0)

        // Main reads the type from the bytes: a refused message stays in the box, unsent.
        const message = chat.getByRole('textbox', { name: 'Message' })
        await files.setInputFiles({
          name: 'fake.png',
          mimeType: 'image/png',
          buffer: Buffer.from('not an image')
        })
        await message.fill('Is this an image?')
        await message.press('Enter')
        await expect(chat.getByRole('alert')).toContainText(
          'Only PNG, JPEG, GIF and WebP images can be sent.'
        )
        await expect(chat.getByLabel('Your message')).toHaveCount(0)
        await expect(message).toHaveValue('Is this an image?')
        await attached.getByRole('button', { name: 'Remove fake.png' }).click()
        await expect(attached).toHaveCount(0)

        // The replayer checks the prompt carries the image's bytes, as recorded.
        await files.setInputFiles(image)
        await expect(attached.getByRole('img', { name: 'red-square.png' })).toBeVisible()
        await message.fill('What colour is the attached image? Reply with one word.')
        await saveScreenshot(page, 'chat-image-attached')
        await message.press('Enter')
        const sent = chat.getByLabel('Your message')
        await expect(sent.getByRole('img', { name: 'Attached image 1' })).toBeVisible()
        await expect(sent).toContainText('What colour is the attached image?')
        await expect(attached).toHaveCount(0)
        await expect(chat.getByLabel("Claude's reply")).toHaveText('Red')
        await saveScreenshot(page, 'chat-image')
      },
      { userDataDir: userData, env: replaying('image') }
    )
  } finally {
    await cleanup()
  }
})

test('the chat shows why the agent stopped when it fails', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        const message = chat.getByRole('textbox', { name: 'Message' })
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        // The recording expects another prompt: the replayer exits with what it expected.
        await message.fill('Something the recording never saw')
        await message.press('Enter')
        await expect(chat.getByRole('alert').first()).toContainText("doesn't match the client")
        await expect(chat).toContainText('The chat ended.')
        await expect(message).toBeDisabled()
        // With no prompt box to take the keys, the panel takes them, so Toggle Chat still hides it.
        // A click on the main area's empty corner takes the keys out of the chat.
        await page.getByRole('main').click({ position: { x: 4, y: 4 } })
        await expect(message).not.toBeFocused()
        await toggleChatKey(page)
        await expect(chat).toBeFocused()
        await toggleChatKey(page)
        await expect(chat).toBeHidden()
        await toggleChatKey(page)
        await expect(chat).toContainText('The chat ended.')
      },
      { userDataDir: userData, env: replaying('answer') }
    )
  } finally {
    await cleanup()
  }
})

test('a permission request waits for the user, and Yes lets the tool run', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        // Manual mode asks before every change.
        await picker(chat, 'Mode').click()
        await page.getByRole('option', { name: 'Manual' }).click()
        await expect(picker(chat, 'Mode')).toHaveText('Manual')
        const message = chat.getByRole('textbox', { name: 'Message' })
        await message.fill(
          'Create the file notes.txt containing the word hello, with the Write tool.'
        )
        await message.press('Enter')
        const request = chat.getByRole('region', { name: 'Permission request' })
        await expect(request).toContainText('notes.txt')
        await saveScreenshot(page, 'chat-permission')
        // Hidden, the chat's Chat button says a request waits; shown again, the request is there.
        const chatButton = page
          .getByRole('navigation', { name: 'Tool windows' })
          .getByRole('button', { name: /^Chat/ })
        await expect(chatButton).toHaveAccessibleName('Chat')
        await chatButton.click()
        await expect(chat).toBeHidden()
        await expect(chatButton).toHaveAccessibleName('Chat (a request waits for you)')
        await chatButton.click()
        await expect(chatButton).toHaveAccessibleName('Chat')
        await expect(request.getByRole('button')).toHaveText([
          'Yes',
          'Yes, allow all edits during this session',
          'No'
        ])
        await request.getByRole('button', { name: 'Yes', exact: true }).click()
        await expect(request.getByRole('button')).toHaveCount(0)
        await expect(request).toContainText('Yes')
        await expect(chat.getByLabel("Claude's reply")).toContainText('created notes.txt')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
      },
      { userDataDir: userData, env: replaying('permission') }
    )
  } finally {
    await cleanup()
  }
})

test('Stop cancels a running command and the chat takes the next message', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        const message = chat.getByRole('textbox', { name: 'Message' })
        await message.fill('Use Bash to run exactly this command: sleep 20; echo finished')
        await message.press('Enter')
        await expect(chat.getByRole('group', { name: /sleep 20/ })).toBeVisible()
        await chat.getByRole('button', { name: 'Stop (Esc)' }).click()
        await expect(chat.getByText('Stopped.')).toBeVisible()
        await expect(chat.getByRole('group', { name: /sleep 20/ })).toContainText('Error')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
        await expect(message).toBeEnabled()
      },
      { userDataDir: userData, env: replaying('cancel') }
    )
  } finally {
    await cleanup()
  }
})

test('New Chat asks before it stops a running turn, and Cancel keeps the turn running', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        const message = chat.getByRole('textbox', { name: 'Message' })
        await message.fill('Use Bash to run exactly this command: sleep 20; echo finished')
        await message.press('Enter')
        await expect(chat.getByRole('group', { name: /sleep 20/ })).toBeVisible()

        const confirm = page.getByRole('alertdialog', { name: 'Start a new chat?' })
        await newChatKey(page)
        await expect(confirm).toContainText('The agent is still working.')
        await saveScreenshot(page, 'chat-new-while-busy')
        await confirm.getByRole('button', { name: 'Cancel' }).click()
        await expect(confirm).toHaveCount(0)
        await expect(chat.getByRole('button', { name: 'Stop (Esc)' })).toBeVisible()
        await expect(chat.getByLabel('Your message')).toHaveCount(1)
        // Cancel gives the keys back to the prompt box, where the draft goes on.
        await expect(message).toBeFocused()
        // Escape cancels it the same way, without stopping the turn.
        await newChatKey(page)
        await expect(confirm).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(confirm).toHaveCount(0)
        await expect(message).toBeFocused()
        await expect(chat.getByRole('button', { name: 'Stop (Esc)' })).toBeVisible()

        // The panel's New Chat asks the same; yes starts over.
        await chat.getByRole('button', { name: /^New Chat/ }).click()
        await confirm.getByRole('button', { name: 'New Chat' }).click()
        await expect(chat.getByLabel('Your message')).toHaveCount(0)
        await expect(chat.getByRole('group', { name: /sleep 20/ })).toHaveCount(0)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeEnabled()
        await expect(message).toBeFocused()
      },
      { userDataDir: userData, env: replaying('cancel') }
    )
  } finally {
    await cleanup()
  }
})

test('the chat runs in the folder picked for it, and moving a conversation asks first', async () => {
  const [dir, cleanProject] = await makeTempDir('chat')
  const projects = await realpath(dir)
  const repo = join(projects, 'repo')
  const other = join(projects, 'other')
  await cp(join(fixtures, 'repo'), repo, { recursive: true })
  await cp(join(fixtures, 'repo'), other, { recursive: true })
  await writeFile(
    join(other, 'src', 'greeting.js'),
    '/** The other folder. */\nexport function greeting(name) {\n  return name\n}\n'
  )
  const [userData, cleanUserData] = await seedWorkspace([
    { path: repo, kind: 'folder' },
    { path: other, kind: 'folder' }
  ])
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await toggleChatKey(page)
        const chat = panel(page)
        const folder = picker(chat, 'Folder')
        const send = chat.getByRole('button', { name: 'Send (Enter)' })
        await expect(send).toBeEnabled()
        // Nothing open to work in: the first folder.
        await expect(folder).toHaveText('repo')
        const message = chat.getByRole('textbox', { name: 'Message' })
        await message.fill('a draft')
        await folder.click()
        await expect(page.getByRole('option')).toHaveText(['repo', 'other'])
        await saveScreenshot(page, 'chat-folder-picker')
        await page.getByRole('option', { name: 'other' }).click()
        // Nothing sent yet: the chat starts over there at once, keeping the draft.
        await expect(folder).toHaveText('other')
        await expect(message).toHaveValue('a draft')
        await expect(send).toBeEnabled()

        await message.fill(question)
        await message.press('Enter')
        const reply = chat.getByLabel("Claude's reply")
        await expect(reply).toContainText('src/main.js:3 prints it')
        await expect(send).toBeVisible()
        // Its paths are its folder's: the agent runs there.
        await reply.getByRole('button', { name: 'src/greeting.js:2' }).click()
        await expect(tab(page, 'greeting.js')).toBeVisible()
        await expect(lines(page)).toContainText('The other folder.')

        // Another folder would end the conversation, so it asks; Cancel keeps it where it is.
        const confirm = page.getByRole('alertdialog', { name: 'Start a new chat in repo?' })
        await folder.click()
        await page.getByRole('option', { name: 'repo' }).click()
        await expect(confirm).toContainText('Starting over ends this conversation.')
        await confirm.getByRole('button', { name: 'Cancel' }).click()
        await expect(confirm).toHaveCount(0)
        await expect(folder).toHaveText('other')
        await expect(reply).toContainText('src/main.js:3 prints it')
        await folder.click()
        await page.getByRole('option', { name: 'repo' }).click()
        await confirm.getByRole('button', { name: 'New Chat' }).click()
        await expect(folder).toHaveText('repo')
        await expect(reply).toHaveCount(0)
        await expect(send).toBeEnabled()
        await expect(message).toBeFocused()
      },
      { userDataDir: userData, env: await replayingAnswerBesideAFolder(projects) }
    )
  } finally {
    await cleanUserData()
    await cleanProject()
  }
})

test("a chat opened from a worktree's terminal runs in that worktree", async () => {
  const { projects, repo, cleanup } = await makeRepo()
  const feature = join(projects, 'app-feature')
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', feature)
  const [userData, cleanUserData] = await seedWorkspace([{ path: repo, kind: 'project' }])
  try {
    await withApp(
      async (_app, page) => {
        await page.getByRole('button', { name: 'Worktrees (1)', exact: true }).click()
        await page.getByRole('listitem', { name: 'feature worktree' }).click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Open Terminal Here' }).click()
        await expect(page.getByTestId('terminal-pane')).toBeVisible()
        await toggleChatKey(page)
        const chat = panel(page)
        const folder = picker(chat, 'Folder')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeEnabled()
        await expect(folder).toHaveText('app-feature (feature)')
        await saveScreenshot(page, 'chat-folder-worktree')
        await folder.click()
        await expect(page.getByRole('option')).toHaveText(['app', 'app-feature (feature)'])
      },
      { userDataDir: userData, env: await replayingAnswerBesideAFolder(projects) }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})

test('Generate Workspace Map writes the map file, which Edit Workspace Map opens', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('Haiku 5.5')
        await chat.getByRole('button', { name: 'Generate Workspace Map' }).click()
        await expect(chat.getByText(/^Wrote the workspace map to /)).toBeVisible()
        expect(
          await readFile(join(userData, 'workspaces', 'default.workspace.md'), 'utf8')
        ).toMatch(/^<!-- workspace -->\n#+ Workspace map\n/)
        await chat.getByRole('button', { name: 'Edit Workspace Map' }).click()
        await expect(tab(page, 'default.workspace.md')).toBeVisible()
        await expect(editor(page).locator('.view-lines')).toContainText('Workspace map')
      },
      { userDataDir: userData, env: replaying('map') }
    )
  } finally {
    await cleanup()
  }
})

test('with Hatfield chosen, the chat runs its profile, shows its model and effort, and asks its approvals', async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    // The Hatfield profile runs the replayer, which answers with the recording of `hatfield acp`.
    await writeFile(
      join(userData, 'settings.json'),
      JSON.stringify({
        'chat.provider': 'hatfield',
        'agents.hatfield': {
          executable: process.execPath,
          args: [join(fixtures, 'acp-replayer.mjs')],
          env: { HATFIELD_CHAT_CASSETTE: join(fixtures, 'hatfield', 'chat.jsonl') }
        }
      })
    )
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        await expect(picker(chat, 'Model')).toHaveText('openai-codex/gpt-6-astra')
        await expect(picker(chat, 'Effort')).toHaveText('medium')
        await expect(picker(chat, 'Mode')).toHaveCount(0)
        await expect(chat.getByText('Ask Hatfield', { exact: true })).toBeVisible()
        await picker(chat, 'Effort').click()
        await page.getByRole('option', { name: 'low', exact: true }).click()
        await expect(picker(chat, 'Effort')).toHaveText('low')

        const message = chat.getByRole('textbox', { name: 'Message' })
        await message.fill(
          'Where is the greeting implemented? Reply in one sentence with a path:line reference.'
        )
        await message.press('Enter')
        const reply = chat.getByLabel("Hatfield's reply")
        await expect(reply.last()).toContainText('src/greeting.js:2')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()

        const remove = 'Use bash to run exactly this command once: rm -f notes.txt'
        await message.fill(remove)
        await message.press('Enter')
        const request = chat.getByRole('region', { name: 'Permission request' })
        await expect(request).toContainText('Allow destructive command?')
        await expect(request.getByRole('button')).toHaveText(['✅ Allow', '❌ Deny'])
        await saveScreenshot(page, 'chat-hatfield-permission')
        await request.getByRole('button', { name: '❌ Deny' }).click()
        await expect(reply.last()).toContainText('blocked by SafeGuard')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()

        await message.fill(`${remove} (I changed my mind: allow it this time.)`)
        await message.press('Enter')
        await expect(request.last().getByRole('button')).toHaveText(['✅ Allow', '❌ Deny'])
        await request.last().getByRole('button', { name: '✅ Allow' }).click()
        await expect(reply.last()).toContainText('successfully')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()

        await message.fill('Use bash to run exactly this command: sleep 20; echo finished')
        await message.press('Enter')
        await expect(chat.getByRole('group', { name: /sleep 20/ })).toBeVisible()
        await chat.getByRole('button', { name: 'Stop (Esc)' }).click()
        await expect(chat.getByText('Stopped.')).toBeVisible()
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeVisible()
        await saveScreenshot(page, 'chat-hatfield')
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanup()
  }
})

test("typing / offers the commands the chat's agent advertises, and choosing one only fills the prompt", async () => {
  const [, userData, cleanup] = await recordedProject()
  try {
    // The replay of Hatfield advertising two prompt templates, one with an input hint.
    await writeFile(
      join(userData, 'settings.json'),
      JSON.stringify({
        'chat.provider': 'hatfield',
        'agents.hatfield': {
          executable: process.execPath,
          args: [join(fixtures, 'acp-replayer.mjs')],
          env: { HATFIELD_CHAT_CASSETTE: join(fixtures, 'hatfield', 'commands.jsonl') }
        }
      })
    )
    await withApp(
      async (_app, page) => {
        await expect(page.getByRole('main')).toBeVisible()
        await newChatKey(page)
        const chat = panel(page)
        const message = chat.getByRole('textbox', { name: 'Message' })
        const menu = chat.getByRole('listbox', { name: 'Commands' })
        const options = menu.getByRole('option')
        await expect(chat.getByRole('button', { name: 'Send (Enter)' })).toBeEnabled()
        await message.pressSequentially('/')
        await expect(options).toHaveText([
          '/explainExplain the code around the cursor',
          '/review <focus>Review the staged changes'
        ])
        await expect(options.first()).toHaveAttribute('aria-selected', 'true')
        await expect(message).toHaveAttribute('aria-controls', /.+/)
        await saveScreenshot(page, 'chat-commands')
        // Down moves the selection; Enter takes it into the prompt and sends nothing.
        await message.press('ArrowDown')
        await expect(options.last()).toHaveAttribute('aria-selected', 'true')
        await message.press('Enter')
        await expect(message).toHaveValue('/review ')
        await expect(menu).toHaveCount(0)
        await expect(chat.getByLabel('Your message')).toHaveCount(0)

        // Filtered by what follows the `/`, whatever its case; Escape closes it and keeps the text.
        await message.fill('')
        await message.pressSequentially('/E')
        await expect(options).toHaveText(['/explainExplain the code around the cursor'])
        await message.press('Escape')
        await expect(menu).toHaveCount(0)
        await expect(message).toHaveValue('/E')
        // Typing on opens it again; Tab chooses too.
        await message.pressSequentially('x')
        await expect(options).toHaveCount(1)
        await message.press('Tab')
        await expect(message).toHaveValue('/explain ')
        await expect(menu).toHaveCount(0)
        // No match, or a space after the name: no menu.
        await message.fill('/zzz')
        await expect(menu).toHaveCount(0)
        await message.fill('/review x')
        await expect(menu).toHaveCount(0)
        // A click chooses a row.
        await message.fill('/')
        await options.last().click()
        await expect(message).toHaveValue('/review ')
        await expect(message).toBeFocused()
        await expect(chat.getByLabel('Your message')).toHaveCount(0)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanup()
  }
})
