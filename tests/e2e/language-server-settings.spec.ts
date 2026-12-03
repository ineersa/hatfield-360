import { expect, type Page, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clickMenuItem } from './app-menu'
import { editor, item, openFile, showView, tab } from './editor-page'
import { makeTempDir, withApp } from './launch-app'

/**
 * A `gopls` whose one code lens shows what it was given: its initialization options, the settings
 * pushed to it, and the answer to the `workspace/configuration` request it makes on each push. It
 * asks the editor to fetch its lenses again once it has that answer.
 */
const OPTIONS_SERVER = `
let buffer = Buffer.alloc(0)
let init = null
let pushed = null
let pulled = null
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body)
}
const zero = { line: 0, character: 0 }
const handle = (message) => {
  if (message.method === 'initialize') {
    init = message.params.initializationOptions
    send({ id: message.id, result: { capabilities: { textDocumentSync: 1, codeLensProvider: {} } } })
  } else if (message.method === 'textDocument/codeLens') {
    const title = 'init ' + JSON.stringify(init) + ' | pushed ' + JSON.stringify(pushed) + ' | pulled ' + JSON.stringify(pulled)
    send({ id: message.id, result: [{ range: { start: zero, end: zero }, command: { title, command: '' } }] })
  } else if (message.method === 'workspace/didChangeConfiguration') {
    pushed = message.params.settings.gopls
    send({ id: 'pull', method: 'workspace/configuration', params: { items: [{ section: 'gopls' }] } })
  } else if (message.id === 'pull' && !message.method) {
    pulled = message.result[0]
    send({ id: 'refresh', method: 'workspace/codeLens/refresh' })
  } else if (message.method === 'exit') process.exit(0)
  else if (message.id !== undefined && message.method) send({ id: message.id, result: null })
}
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const end = buffer.indexOf('\\r\\n\\r\\n')
    if (end < 0) return
    const length = Number(/Content-Length: (\\d+)/i.exec(buffer.subarray(0, end).toString())[1])
    if (buffer.length < end + 4 + length) return
    handle(JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString()))
    buffer = buffer.subarray(end + 4 + length)
  }
})
`

const options = (page: Page) => editor(page).locator('.codelens-decoration')

const userFile = (settings: object, initializationOptions: object): string =>
  `// Edited by the test\n${JSON.stringify({ Go: { settings: { gopls: settings }, initializationOptions } }, null, 2)}\n`

test('language-servers.json and the workspace reach the servers, live for settings and by restart for start options, and Settings lists every server', async () => {
  const [dir, cleanDir] = await makeTempDir('language-server-settings')
  const project = join(dir, 'project')
  const home = join(dir, 'home')
  const bin = join(dir, 'bin')
  await Promise.all([
    mkdir(project),
    mkdir(join(home, 'intelephense'), { recursive: true }),
    mkdir(bin)
  ])
  await writeFile(join(project, 'go.mod'), 'module example.com/project\n')
  await writeFile(join(project, 'main.go'), 'package main\n')
  // The second name the app looks for, so Settings shows which one it found.
  await writeFile(join(home, 'intelephense', 'license.txt'), 'KEY\n')
  await writeFile(join(bin, 'gopls'), `#!${process.execPath}\n${OPTIONS_SERVER}`, { mode: 0o755 })
  const [userData, cleanUserData] = await makeTempDir('user-data')
  await mkdir(join(userData, 'workspaces'))
  const workspaceFile = join(userData, 'workspaces', 'default.hatfield-workspace')
  const workspace = (gopls: object, extra: object = {}): string =>
    JSON.stringify({
      version: 1,
      folders: [{ path: project, kind: 'folder' }],
      // Its build flags are refused: they reach every go command gopls runs.
      languageServers: {
        Go: { settings: { gopls }, initializationOptions: { buildFlags: ['-tags=workspace'] } },
        ...extra
      }
    })
  await writeFile(workspaceFile, workspace({ staticcheck: true }))
  const file = join(userData, 'language-servers.json')
  try {
    await withApp(
      async (app, page) => {
        // The page follows the menu once it has loaded the workspace.
        await showView(page, 'Files')
        await expect(item(page, 'project')).toBeVisible()
        // First opened from the menu, the file explains itself around an empty object.
        await clickMenuItem(app, 'open-language-servers-json')
        await expect(tab(page, 'language-servers.json')).toHaveAttribute('aria-selected', 'true')
        await expect(editor(page)).toContainText('Options for the language servers, keyed by')

        await writeFile(
          file,
          userFile({ from: 'user', staticcheck: false }, { buildFlags: ['-tags=user'] })
        )
        await openFile(page, 'project', 'main.go')
        await expect(options(page)).toContainText(
          'init {"buildFlags":["-tags=user"]} | pushed {"from":"user","staticcheck":true} | pulled {"from":"user","staticcheck":true}'
        )

        // Settings reach the running server: pushed, and its next request answered with them.
        await writeFile(
          file,
          userFile({ from: 'saved', staticcheck: false }, { buildFlags: ['-tags=user'] })
        )
        await expect(options(page)).toContainText(
          'init {"buildFlags":["-tags=user"]} | pushed {"from":"saved","staticcheck":true} | pulled {"from":"saved","staticcheck":true}'
        )

        // Start options restart it with them.
        await writeFile(
          file,
          userFile({ from: 'saved', staticcheck: false }, { buildFlags: ['-tags=again'] })
        )
        await expect(options(page)).toContainText('init {"buildFlags":["-tags=again"]}')

        // A file that doesn't parse names its line and keeps the options in force.
        await writeFile(file, '{\n  "Go": {\n')
        const problem = page
          .getByRole('alert')
          .filter({ hasText: 'language-servers.json has an error on line 3' })
        await expect(problem).toContainText('the last good options stay in force')
        await expect(options(page)).toContainText(
          'init {"buildFlags":["-tags=again"]} | pushed {"from":"saved"'
        )

        // The workspace file edited by hand reaches the running server too.
        await writeFile(
          workspaceFile,
          workspace({ staticcheck: true, edited: 'by hand' }, { Golang: { settings: {} } })
        )
        await expect(options(page)).toContainText(
          'pulled {"from":"saved","staticcheck":true,"edited":"by hand"}'
        )

        // Broken by hand, it keeps the block last read, not the one the workspace was opened with.
        await writeFile(workspaceFile, '{ "version": 1,')
        await writeFile(
          file,
          userFile({ from: 'later', staticcheck: false }, { buildFlags: ['-tags=again'] })
        )
        await expect(options(page)).toContainText(
          'pulled {"from":"later","staticcheck":true,"edited":"by hand"}'
        )

        await clickMenuItem(app, 'open-settings')
        const section = page.getByRole('region', { name: 'Language servers' })
        const go = section.getByRole('listitem', { name: 'Go language server' })
        await expect(go).toContainText(join(bin, 'gopls'))
        await expect(go).toContainText(
          "Your settings and start options from language-servers.json, with this workspace's settings and start options over them."
        )
        await expect(go.getByRole('alert')).toContainText('initializationOptions.buildFlags')
        // An entry for no known server is named, not silently dropped.
        await expect(
          section.getByRole('alert', { name: 'Workspace language server problems' })
        ).toContainText('names "Golang", which isn\'t a language server')
        const licence = section.getByRole('group', { name: 'Intelephense licence key' })
        await expect(licence).toContainText('Licence key: found')
        await expect(licence.getByRole('listitem')).toHaveText([
          join(home, 'intelephense', 'licence.txt'),
          `${join(home, 'intelephense', 'license.txt')}found`
        ])
        await expect(
          section.getByRole('listitem', { name: 'TypeScript language server' })
        ).toContainText('Comes with the app')
        await section.getByRole('listitem', { name: 'Go language server' }).scrollIntoViewIfNeeded()
        await page.screenshot({ path: test.info().outputPath('language-server-settings.png') })
      },
      { userDataDir: userData, env: { PATH: bin, HOME: home } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
  }
})
