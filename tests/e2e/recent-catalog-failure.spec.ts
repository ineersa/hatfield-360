import { expect, test } from '@playwright/test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

test('a Hatfield catalog that fails is a notification naming the reason Hatfield printed', async () => {
  const [made, cleanDir] = await makeTempDir('catalog-failure')
  const project = join(await realpath(made), 'app')
  await mkdir(join(project, '.hatfield'), { recursive: true })
  await writeFile(join(project, '.hatfield', 'state.sqlite'), 'store')
  // As Hatfield does for a settings file it rejects: an exception dump on stdout, exit 255.
  const script = join(made, 'rejecting-hatfield.mjs')
  await writeFile(
    script,
    `console.log('InvalidArgumentException {#508')
console.log('  #message: "Invalid key for forks.extensions: \\u0022always_on\\u0022 is not supported."')
console.log('}')
process.exit(255)\n`
  )
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'project' }])
  try {
    await writeFile(
      join(userData, 'settings.json'),
      JSON.stringify({
        'terminal.gpuAcceleration': false,
        'agents.hatfield': { executable: process.execPath, args: [script] }
      })
    )
    await withApp(
      async (_app, page) => {
        const reason =
          'Hatfield: could not read the app catalog (exit 255: Invalid key for forks.extensions: "always_on" is not supported.).'
        await expect(page.getByRole('status').filter({ hasText: reason })).toBeVisible()
        const bell = page.getByRole('navigation', { name: 'Tool windows' })
        await bell.getByRole('button', { name: 'Notifications (1)' }).click()
        const panel = page.getByRole('complementary', { name: 'Notifications panel' })
        await expect(panel).toContainText('Recent sessions')
        await expect(panel).toContainText(reason)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
  }
})
