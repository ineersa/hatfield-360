import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

const conversation = (index: number) => `a9000000-0000-4000-8000-${String(index).padStart(12, '0')}`

/** AGY's summary index, with the columns AGY 1.5 has that the app reads. */
function writeSummaries(dataDir: string, rows: { id: string; title: string; cwd: string }[]) {
  const database = new DatabaseSync(join(dataDir, 'conversation_summaries.db'))
  database.exec(`CREATE TABLE conversation_summaries (
    conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT "", preview text NOT NULL DEFAULT "",
    last_modified_time datetime NOT NULL, workspace_uris text NOT NULL,
    parent_conversation_id text NOT NULL DEFAULT "", nesting_depth integer NOT NULL DEFAULT 0,
    last_user_input_time datetime NOT NULL)`)
  const insert = database.prepare(
    "INSERT INTO conversation_summaries VALUES (?, ?, '', ?, ?, '', 0, '0001-01-01 00:00:00+00:00')"
  )
  const modified = new Date(Date.now() - 60_000)
    .toISOString()
    .replace('T', ' ')
    .replace('Z', '+00:00')
  for (const row of rows)
    insert.run(row.id, row.title, modified, JSON.stringify([pathToFileURL(row.cwd).href]))
  database.close()
}

test('AGY launches from the project menu, and its saved conversations resume from Recent', async () => {
  const [root, cleanup] = await makeTempDir('agy')
  try {
    const project = join(root, 'agy-project')
    const home = join(root, 'home')
    const data = join(home, '.gemini', 'antigravity-cli')
    await mkdir(project)
    await mkdir(data, { recursive: true })
    writeSummaries(data, [
      { id: conversation(1), title: 'Port the extension', cwd: project },
      { id: conversation(2), title: 'Somewhere else', cwd: join(root, 'elsewhere') }
    ])
    const [userDataDir, cleanUserData] = await seedWorkspace([{ path: project, kind: 'project' }])
    try {
      await writeFile(
        join(userDataDir, 'settings.json'),
        JSON.stringify({
          'terminal.gpuAcceleration': false,
          'agents.agy': {
            executable: process.execPath,
            args: [resolve(__dirname, 'fixtures/agent-scenario.mjs'), 'agy', 'unused', 'agy'],
            env: { HOME: home }
          }
        })
      )
      await withApp(
        async (_app, page) => {
          const recent = page.getByRole('button', { name: 'Recent 1', exact: true })
          await recent.click()
          const group = page.getByRole('list', { name: 'agy-project recent sessions' })
          await expect(group.getByRole('button', { name: /^Resume / })).toHaveText([
            /Port the extension/
          ])

          await group.getByRole('button', { name: 'Resume Port the extension' }).click()
          const panes = page.getByTestId('terminal-pane')
          await expect(page.getByRole('button', { name: /^AGY .*AGY resume 001/ })).toBeVisible()
          await expect(panes.first().locator('.xterm-rows')).toContainText(`Directory: ${project}`)

          await page
            .getByRole('listitem', { name: 'agy-project', exact: true })
            .click({ button: 'right' })
          await page.getByRole('menuitem', { name: 'Launch AGY', exact: true }).click()
          await expect(page.getByRole('tab')).toHaveCount(2)
          await expect(page.getByRole('tabpanel').locator('.xterm-rows')).toContainText(
            'Scenario ready: agy'
          )
          // Until AGY has a plugin that reports, its row is a process with no activity.
          await expect(
            page.getByRole('button', { name: /^AGY · ID not reported/ })
          ).toHaveAttribute('aria-description', /Activity not reported/)
        },
        { userDataDir }
      )
    } finally {
      await cleanUserData()
    }
  } finally {
    await cleanup()
  }
})
