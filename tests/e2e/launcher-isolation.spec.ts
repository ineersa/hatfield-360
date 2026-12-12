import { expect, test } from '@playwright/test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const sessionId = 'abcdef01-1234-4234-8234-000000000001'

test('a launch lists no AGY or Claude conversations of the home folder it starts with', async () => {
  // What the runner's own agents leave in a home folder: an AGY catalog, here one that can't be read,
  // and a Claude transcript of this test's own project.
  const [home, cleanHome] = await makeTempDir('home')
  const [made, cleanMade] = await makeTempDir('launcher-isolation')
  const project = join(await realpath(made), 'app')
  await mkdir(project)
  await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
  await writeFile(
    join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'),
    'not a database'
  )
  const transcript = join(
    home,
    '.claude',
    'projects',
    project.replace(/[^a-zA-Z0-9]/g, '-'),
    `${sessionId}.jsonl`
  )
  await mkdir(dirname(transcript), { recursive: true })
  await writeFile(
    transcript,
    [
      {
        type: 'user',
        isSidechain: false,
        sessionId,
        cwd: project,
        timestamp: new Date().toISOString(),
        uuid: '12345678-1234-4234-8234-123456789abc',
        message: { role: 'user', content: 'a prompt of the runner' }
      },
      { type: 'custom-title', sessionId, customTitle: 'Runner conversation' }
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n'
  )
  // The launch's own settings.json, as most tests write one.
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'project' }])
  await writeFile(join(userData, 'settings.json'), '{ "terminal.gpuAcceleration": false }')
  try {
    await withApp(
      async (_app, page) => {
        const catalog = await page.evaluate(async () => {
          const { terminalGeneration } = await globalThis.desktop.getWorkspace()
          const { sessions, errors } =
            await globalThis.desktop.getRecentConversations(terminalGeneration)
          return { sessions, errors }
        })
        expect(catalog).toEqual({ sessions: [], errors: [] })
      },
      { userDataDir: userData, env: { HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanMade()
    await cleanHome()
  }
})
