import { expect, type Page, test } from '@playwright/test'
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { editor, openFile, showView, tab } from './editor-page'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

// Nothing here waits on a real language server: how fast one answers depends on machine load. A
// fake one that answers at once stands in where a test needs a server running.

test("Python's search path can't open the home folder to the page: PYTHONPATH=$HOME reads no key", async () => {
  const [made, cleanDir] = await makeTempDir('library-home')
  const home = join(await realpath(made), 'home')
  const sitePackages = join(home, '.local', 'lib', 'python3.12', 'site-packages')
  await mkdir(join(home, '.ssh'), { recursive: true })
  await mkdir(sitePackages, { recursive: true })
  await writeFile(join(home, '.ssh', 'id_ed25519'), 'secret key\n')
  await writeFile(join(sitePackages, 'acme.py'), 'NAME = "acme"\n')
  try {
    await withApp(
      async (_app, page) => {
        await page.waitForLoadState()
        const read = (path: string) =>
          page.evaluate(
            `window.desktop.readTextFile(${JSON.stringify(path)}).then((file) => file.kind, () => 'refused')`
          )
        expect(await read(join(home, '.ssh', 'id_ed25519'))).toBe('refused')
        // Python's own folders in home stay readable, as Go to Definition needs them.
        expect(await read(join(sitePackages, 'acme.py'))).toBe('text')
      },
      { env: { HOME: home, PYTHONPATH: [home, sitePackages].join(delimiter) } }
    )
  } finally {
    await cleanDir()
  }
})

test('a language server that is not installed is named once, and its files still open highlighted', async () => {
  const [dir, cleanDir] = await makeTempDir('language-server-missing')
  const project = join(await realpath(dir), 'project')
  await mkdir(project)
  await writeFile(join(project, 'go.mod'), 'module example.com/project\n')
  await writeFile(join(project, 'main.go'), 'package main\n\nfunc main() {}\n')
  await writeFile(join(project, 'other.go'), 'package main\n\nfunc other() {}\n')
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  const [emptyPath, cleanPath] = await makeTempDir('empty-path')
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'project', 'main.go')
        const bell = page.getByRole('navigation', { name: 'Tool windows' })
        await expect(bell.getByRole('button', { name: 'Notifications (1)' })).toBeVisible()
        await openFile(page, 'project', 'other.go')
        await expect(editor(page)).toContainText('func other() {}')
        // Highlighted by its grammar: the keyword has its own token.
        await expect(
          editor(page).locator('.view-line span span', { hasText: /^func$/ })
        ).toBeVisible()
        await bell.getByRole('button', { name: 'Notifications (1)' }).click()
        const panel = page.getByRole('complementary', { name: 'Notifications panel' })
        await expect(panel).toContainText('No Go language server')
        await expect(panel).toContainText(
          "gopls isn't installed. Install it with `go install golang.org/x/tools/gopls@latest`."
        )
      },
      // gopls is looked up on PATH; this one has nothing in it.
      { userDataDir: userData, env: { PATH: emptyPath } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanPath()
  }
})

/**
 * A `gopls` that asks for progress along with its `initialize` answer (as early as LSP allows, and
 * before the client's own handler is in place), and exits as Intelephense does when the answer is an
 * error. Its progress waits for `done.go` to open.
 */
const PROGRESS_SERVER = `
let buffer = Buffer.alloc(0)
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body)
}
const progress = (value) => send({ method: '$/progress', params: { token: 'index', value } })
const handle = (message) => {
  if (message.method === 'initialize') {
    send({ id: message.id, result: { capabilities: { textDocumentSync: 1 } } })
    send({ id: 'create', method: 'window/workDoneProgress/create', params: { token: 'index' } })
  }
  else if (message.id === 'create') {
    if (message.error) process.exit(1)
    progress({ kind: 'begin', title: 'Indexing', percentage: 0 })
    progress({ kind: 'report', message: '3/6 files', percentage: 50 })
  } else if (message.method === 'textDocument/didOpen' && message.params.textDocument.uri.endsWith('/done.go')) progress({ kind: 'end' })
  else if (message.method === 'exit') process.exit(0)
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

test('a server that asks for progress as soon as it starts keeps running and shows its progress', async () => {
  const [dir, cleanDir] = await makeTempDir('language-server-progress')
  const project = join(await realpath(dir), 'project')
  await mkdir(project)
  await writeFile(join(project, 'go.mod'), 'module example.com/project\n')
  await writeFile(join(project, 'main.go'), 'package main\n\nfunc main() {}\n')
  await writeFile(join(project, 'done.go'), 'package main\n\nfunc done() {}\n')
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  const [bin, cleanBin] = await makeTempDir('fake-gopls')
  await writeFile(join(bin, 'gopls'), `#!${process.execPath}\n${PROGRESS_SERVER}`, { mode: 0o755 })
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'project', 'main.go')
        const status = page.getByRole('status').filter({ hasText: 'Go language server' })
        await expect(status).toHaveText('Go language server: Indexing 3/6 files 50%')
        await openFile(page, 'project', 'done.go')
        await expect(status).toHaveText('Go language server ready')
      },
      { userDataDir: userData, env: { PATH: bin } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
  }
})

/** A Cargo project with one file, as the only workspace folder. */
async function rustProject(dir: string): Promise<string> {
  const project = join(await realpath(dir), 'project')
  await mkdir(join(project, 'src'), { recursive: true })
  await writeFile(join(project, 'Cargo.toml'), '[package]\nname = "project"\nversion = "0.1.0"\n')
  await writeFile(join(project, 'src', 'main.rs'), 'fn main() {}\n')
  return project
}

/** What rustup's rust-analyzer proxy does for every argument when its component isn't installed. */
const RUSTUP_PROXY = `process.stderr.write("error: Unknown binary 'rust-analyzer' in official toolchain 'stable'.\\n"); process.exit(1)`

/**
 * A `rustup` whose default toolchain is `stable-fake`; `which rust-analyzer` names `server` when
 * asked for that toolchain, and fails as rustup does without the component when `server` is null.
 */
const fakeRustup = (server: string | null) => `
const args = process.argv.slice(2).join(' ')
if (args === 'show active-toolchain') console.log('stable-fake (default)')
else if (args === 'which rust-analyzer' && process.env.RUSTUP_TOOLCHAIN === 'stable-fake' && ${JSON.stringify(server)}) console.log(${JSON.stringify(server)})
else { process.stderr.write("error: not a file\\n"); process.exit(1) }
`

const executable = (file: string, script: string) =>
  writeFile(file, `#!${process.execPath}\n${script}\n`, { mode: 0o755 })

/** Answers `--version`, then serves as PROGRESS_SERVER does, only held to `toolchain` if one is given. */
const fakeRustAnalyzer = (toolchain?: string) => `
if (${JSON.stringify(toolchain ?? null)} && (process.env.RUSTUP_TOOLCHAIN !== ${JSON.stringify(toolchain ?? null)} || process.env.RUSTUP_AUTO_INSTALL !== '0')) process.exit(1)
if (process.argv.includes('--version')) { console.log('rust-analyzer 1.0.0'); process.exit(0) }
${PROGRESS_SERVER}`

async function expectRustAnalyzerMissing(page: Page): Promise<void> {
  await showView(page, 'Files')
  await openFile(page, 'project', 'src', 'main.rs')
  await expect(editor(page)).toContainText('fn main() {}')
  const bell = page.getByRole('navigation', { name: 'Tool windows' })
  await bell.getByRole('button', { name: 'Notifications (1)' }).click()
  const panel = page.getByRole('complementary', { name: 'Notifications panel' })
  await expect(panel).toContainText('No Rust language server')
  await expect(panel).toContainText(
    "rust-analyzer isn't installed. Install it with `rustup component add rust-analyzer`."
  )
}

async function expectRustAnalyzerStarted(page: Page): Promise<void> {
  await showView(page, 'Files')
  await openFile(page, 'project', 'src', 'main.rs')
  const status = page.getByRole('status').filter({ hasText: 'Rust language server' })
  await expect(status).toHaveText('Rust language server: Indexing 3/6 files 50%')
}

test('rustup without the rust-analyzer component counts as not installed, though its proxy is on PATH', async () => {
  const [dir, cleanDir] = await makeTempDir('rust-analyzer-proxy')
  const project = await rustProject(dir)
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  const [bin, cleanBin] = await makeTempDir('fake-rustup')
  await executable(join(bin, 'rustup'), fakeRustup(null))
  await executable(join(bin, 'rust-analyzer'), RUSTUP_PROXY)
  try {
    await withApp((_app, page) => expectRustAnalyzerMissing(page), {
      userDataDir: userData,
      env: { PATH: bin }
    })
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
  }
})

test("a Rust file starts the default toolchain's rust-analyzer, not the proxy a project's rust-toolchain.toml steers", async () => {
  const [dir, cleanDir] = await makeTempDir('rust-analyzer-toolchain')
  const project = await rustProject(dir)
  // The proxy would run this repository's own binary; the app never starts the proxy.
  await mkdir(join(project, 'tc', 'bin'), { recursive: true })
  await writeFile(join(project, 'rust-toolchain.toml'), '[toolchain]\npath = "./tc"\n')
  await executable(join(project, 'tc', 'bin', 'rust-analyzer'), 'process.exit(1)')
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  const [bin, cleanBin] = await makeTempDir('fake-rustup')
  const [toolchain, cleanToolchain] = await makeTempDir('fake-toolchain')
  const server = join(toolchain, 'rust-analyzer')
  await executable(server, fakeRustAnalyzer('stable-fake'))
  await executable(join(bin, 'rustup'), fakeRustup(server))
  await executable(join(bin, 'rust-analyzer'), RUSTUP_PROXY)
  try {
    await withApp((_app, page) => expectRustAnalyzerStarted(page), {
      userDataDir: userData,
      env: { PATH: bin }
    })
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
    await cleanToolchain()
  }
})

test('without rustup, a Rust file starts rust-analyzer from PATH', async () => {
  const [dir, cleanDir] = await makeTempDir('rust-analyzer')
  const project = await rustProject(dir)
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  const [bin, cleanBin] = await makeTempDir('fake-rust-analyzer')
  await executable(join(bin, 'rust-analyzer'), fakeRustAnalyzer())
  try {
    await withApp((_app, page) => expectRustAnalyzerStarted(page), {
      userDataDir: userData,
      env: { PATH: bin }
    })
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
  }
})

/**
 * A `gopls` that offers a command, as Intelephense and gopls do, and answers a hover with its own
 * folder's name.
 */
const COMMAND_SERVER = `
let buffer = Buffer.alloc(0)
let root = ''
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body)
}
const handle = (message) => {
  if (message.method === 'initialize') {
    root = message.params.rootPath.split('/').pop()
    send({
      id: message.id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          hoverProvider: true,
          executeCommandProvider: { commands: ['fake.organizeImports'] }
        }
      }
    })
  } else if (message.method === 'textDocument/hover') {
    send({ id: message.id, result: { contents: { kind: 'plaintext', value: 'hover from ' + root } } })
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

test('two folders each get a working server of the same language, though the server offers commands', async () => {
  const [dir, cleanDir] = await makeTempDir('language-server-commands')
  const names = ['first', 'second']
  const folders = names.map((name) => join(dir, name))
  for (const [index, name] of names.entries()) {
    const folder = join(dir, name)
    await mkdir(folder)
    await writeFile(join(folder, 'go.mod'), `module example.com/${name}\n`)
    await writeFile(join(folder, `${name}.go`), `package main\n\nfunc in${String(index)}() {}\n`)
  }
  const [userData, cleanUserData] = await seedWorkspace(
    folders.map((path) => ({ path, kind: 'folder' as const }))
  )
  const [bin, cleanBin] = await makeTempDir('fake-gopls')
  await writeFile(join(bin, 'gopls'), `#!${process.execPath}\n${COMMAND_SERVER}`, { mode: 0o755 })
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        const status = page.getByRole('status').filter({ hasText: 'Go language server' })
        await openFile(page, 'first', 'first.go')
        await expect(status).toHaveText('Go language server ready')
        await openFile(page, 'second', 'second.go')
        await expect(status).toHaveText('Go language server ready')
        await editor(page).locator('.view-line span span', { hasText: /^in1$/ }).hover()
        await expect(page.locator('.monaco-hover:not(.hidden)')).toContainText('hover from second')
      },
      { userDataDir: userData, env: { PATH: bin } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
  }
})

/**
 * A `gopls` whose code lenses run its commands: "Mark" inserts a line naming the folder of the server
 * that ran it, "Escape" edits OUTSIDE_FILE and "Refactor" creates `extracted.go`, edits `other.go`
 * and `old.go` and moves `old.go` to `moved/old.go`; each of those two then notes in the file
 * whether its edit was applied. "Linked" runs Mark on `linked/outside.txt` in the folder.
 */
const LENS_SERVER = `
const { pathToFileURL } = require('node:url')
let buffer = Buffer.alloc(0)
let root = ''
let rootPath = ''
let pending = null
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body)
}
const insert = (uri, text) => ({ changes: { [uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: text }] } })
const inRoot = (...names) => pathToFileURL(require('node:path').join(rootPath, ...names)).href
const lens = (title, command, uri) => ({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, command: { title, command, arguments: [uri] } })
const handle = (message) => {
  if (message.method === 'initialize') {
    rootPath = message.params.rootPath
    root = rootPath.split('/').pop()
    send({ id: message.id, result: { capabilities: { textDocumentSync: 1, codeLensProvider: {}, executeCommandProvider: { commands: ['fake.mark', 'fake.escape', 'fake.refactor'] } } } })
  } else if (message.method === 'textDocument/codeLens') {
    const uri = message.params.textDocument.uri
    send({ id: message.id, result: [lens('Mark ' + root, 'fake.mark', uri), lens('Escape ' + root, 'fake.escape', uri), lens('Refactor ' + root, 'fake.refactor', uri), lens('Linked ' + root, 'fake.mark', inRoot('linked', 'outside.txt'))] })
  } else if (message.method === 'workspace/executeCommand') {
    const [uri] = message.params.arguments
    if (message.params.command === 'fake.mark') send({ id: 'mark', method: 'workspace/applyEdit', params: { edit: insert(uri, '// marked by ' + root + '\\n') } })
    else if (message.params.command === 'fake.refactor') {
      pending = uri
      const start = { line: 0, character: 0 }
      send({ id: 'refactor', method: 'workspace/applyEdit', params: { edit: { documentChanges: [
        { kind: 'create', uri: inRoot('extracted.go') },
        { textDocument: { uri: inRoot('extracted.go'), version: null }, edits: [{ range: { start, end: start }, newText: 'package main // extracted\\n' }] },
        { textDocument: { uri: inRoot('other.go'), version: null }, edits: [{ range: { start, end: start }, newText: '// edited without a tab\\n' }] },
        { textDocument: { uri: inRoot('old.go'), version: null }, edits: [{ range: { start, end: start }, newText: '// edited, then moved\\n' }] },
        { kind: 'rename', oldUri: inRoot('old.go'), newUri: inRoot('moved', 'old.go') }
      ] } } })
    } else {
      pending = uri
      send({ id: 'escape', method: 'workspace/applyEdit', params: { edit: insert(pathToFileURL(process.env.OUTSIDE_FILE).href, 'escaped\\n') } })
    }
    send({ id: message.id, result: null })
  } else if (message.id === 'escape' || message.id === 'refactor') {
    const outcome = message.result && message.result.applied ? 'applied' : 'refused ' + (message.result && message.result.failureReason)
    const what = message.id === 'escape' ? 'outside edit' : 'refactoring'
    send({ id: 'note', method: 'workspace/applyEdit', params: { edit: insert(pending, '// ' + what + ' ' + outcome + '\\n') } })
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

const lens = (page: Page, title: string) =>
  editor(page).locator('.codelens-decoration a', { hasText: title })

test("a server's commands run from its code lenses, each on its own folder's server, and can't edit outside the workspace", async () => {
  const [dir, cleanDir] = await makeTempDir('language-server-lenses')
  const real = await realpath(dir)
  const names = ['first', 'second']
  for (const name of names) {
    await mkdir(join(real, name))
    await writeFile(join(real, name, 'go.mod'), `module example.com/${name}\n`)
    await writeFile(join(real, name, `${name}.go`), 'package main\n')
  }
  const outsideFile = join(real, 'outside.txt')
  await writeFile(outsideFile, 'untouched\n')
  await symlink(real, join(real, 'first', 'linked'))
  const [userData, cleanUserData] = await seedWorkspace(
    names.map((name) => ({ path: join(real, name), kind: 'folder' as const }))
  )
  const [bin, cleanBin] = await makeTempDir('fake-gopls')
  await writeFile(join(bin, 'gopls'), `#!${process.execPath}\n${LENS_SERVER}`, { mode: 0o755 })
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'first', 'first.go')
        await openFile(page, 'second', 'second.go')
        // Both servers offer fake.mark; the one for the file it was picked in runs it.
        await lens(page, 'Mark second').click()
        await expect(editor(page)).toContainText('// marked by second')
        // Saved, so quitting doesn't ask about unsaved changes.
        await page.keyboard.press('ControlOrMeta+S')
        await expect(tab(page, 'second.go')).toBeVisible()
        await tab(page, 'first.go').click()
        await lens(page, 'Mark first').click()
        await expect(editor(page)).toContainText('// marked by first')

        await lens(page, 'Escape first').click()
        await expect(editor(page)).toContainText('// outside edit refused')
        expect(await readFile(outsideFile, 'utf8')).toBe('untouched\n')

        // A command naming a file that a link leads out of the workspace is never sent, and says so.
        await lens(page, 'Linked first').click()
        await expect(
          page.getByRole('alert').filter({ hasText: "couldn't run fake.mark" })
        ).toContainText('outside the workspace folders')
        await page.keyboard.press('ControlOrMeta+S')
        await expect(tab(page, 'first.go')).toBeVisible()
      },
      { userDataDir: userData, env: { PATH: bin, OUTSIDE_FILE: outsideFile } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
  }
})

test("a server's refactoring creates, edits and moves files, saving those without a tab, and a moved file's tab follows it", async () => {
  const [dir, cleanDir] = await makeTempDir('language-server-refactor')
  const project = join(await realpath(dir), 'project')
  await mkdir(project)
  await writeFile(join(project, 'go.mod'), 'module example.com/project\n')
  await writeFile(join(project, 'main.go'), 'package main\n')
  await writeFile(join(project, 'other.go'), 'package main\n')
  await writeFile(join(project, 'old.go'), 'package main // old\n')
  const [userData, cleanUserData] = await seedWorkspace([{ path: project, kind: 'folder' }])
  const [bin, cleanBin] = await makeTempDir('fake-gopls')
  await writeFile(join(bin, 'gopls'), `#!${process.execPath}\n${LENS_SERVER}`, { mode: 0o755 })
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await openFile(page, 'project', 'old.go')
        await openFile(page, 'project', 'main.go')
        await lens(page, 'Refactor project').click()
        // The server notes the outcome once the edit, saves included, is done.
        await expect(editor(page)).toContainText('// refactoring applied')
        expect(await readFile(join(project, 'extracted.go'), 'utf8')).toBe(
          'package main // extracted\n'
        )
        expect(await readFile(join(project, 'other.go'), 'utf8')).toBe(
          '// edited without a tab\npackage main\n'
        )
        expect(await readFile(join(project, 'moved', 'old.go'), 'utf8')).toBe(
          'package main // old\n'
        )
        expect(await readFile(join(project, 'old.go'), 'utf8').catch(() => 'gone')).toBe('gone')
        await page.keyboard.press('ControlOrMeta+S')
        await expect(tab(page, 'main.go')).toBeVisible()
        // old.go's tab shows it where it went, with the server's edit unsaved; saving writes it there.
        await tab(page, 'old.go, unsaved').click()
        await expect(editor(page)).toContainText('// edited, then moved')
        await page.keyboard.press('ControlOrMeta+S')
        await expect(tab(page, 'old.go')).toBeVisible()
        expect(await readFile(join(project, 'moved', 'old.go'), 'utf8')).toBe(
          '// edited, then moved\npackage main // old\n'
        )
        expect(await readFile(join(project, 'old.go'), 'utf8').catch(() => 'gone')).toBe('gone')
      },
      { userDataDir: userData, env: { PATH: bin } }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
    await cleanBin()
  }
})
