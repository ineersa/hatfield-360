import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  clientMessageVerdict,
  serverMessageForPage,
  serverRequestAnswer
} from './language-server-policy'

let work = ''
let folder = ''
let root = ''
let inside = ''
let outside = ''
const verdict = (message: unknown) => clientMessageVerdict(message, root, [folder], { fixed: 1 })

beforeAll(async () => {
  work = await realpath(await mkdtemp(join(tmpdir(), 'policy-')))
  folder = join(work, 'app')
  root = join(folder, 'packages', 'web')
  await mkdir(join(folder, 'src'), { recursive: true })
  await mkdir(root, { recursive: true })
  await mkdir(join(work, 'secrets'))
  await writeFile(join(folder, 'src', 'a.ts'), '')
  await writeFile(join(work, 'secrets', 'key.ts'), '')
  inside = pathToFileURL(join(folder, 'src', 'a.ts')).href
  outside = pathToFileURL(join(work, 'secrets', 'key.ts')).href
})

afterAll(() => rm(work, { recursive: true, force: true }))

describe('clientMessageVerdict', () => {
  it('forwards document requests and responses inside the workspace folders', async () => {
    const hover = {
      jsonrpc: '2.0',
      id: 3,
      method: 'textDocument/hover',
      params: { textDocument: { uri: inside }, position: { line: 0, character: 1 } }
    }
    expect(await verdict(hover)).toEqual({ action: 'forward', message: hover })
    const response = { jsonrpc: '2.0', id: 7, result: null }
    expect(await verdict(response)).toEqual({ action: 'forward', message: response })
  })

  it('forwards text that only looks like a document, such as a pasted file URL', async () => {
    const change = {
      jsonrpc: '2.0',
      method: 'textDocument/didChange',
      params: {
        textDocument: { uri: inside, version: 2 },
        contentChanges: [{ text: outside }]
      }
    }
    expect(await verdict(change)).toEqual({ action: 'forward', message: change })
  })

  it('forwards a file not created yet when its folder is inside', async () => {
    const created = pathToFileURL(join(folder, 'src', 'new.ts')).href
    const message = {
      jsonrpc: '2.0',
      method: 'workspace/didCreateFiles',
      params: { files: [{ uri: created }] }
    }
    expect((await verdict(message)).action).toBe('forward')
  })

  it('drops a document reached through a link out of the workspace', async () => {
    await symlink(join(work, 'secrets'), join(folder, 'linked'))
    for (const path of [join(folder, 'linked', 'key.ts'), join(folder, 'linked', 'new.ts')]) {
      const message = {
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: pathToFileURL(path).href,
            languageId: 'typescript',
            version: 1,
            text: ''
          }
        }
      }
      expect((await verdict(message)).action).toBe('drop')
    }
  })

  it('drops any message naming a document outside the workspace folders, however deep', async () => {
    expect(
      (
        await verdict({
          jsonrpc: '2.0',
          method: 'textDocument/didOpen',
          params: { textDocument: { uri: outside, languageId: 'typescript', version: 1, text: '' } }
        })
      ).action
    ).toBe('drop')
    expect(
      (
        await verdict({
          jsonrpc: '2.0',
          method: 'workspace/didChangeWatchedFiles',
          params: {
            changes: [
              { uri: inside, type: 2 },
              { uri: outside, type: 2 }
            ]
          }
        })
      ).action
    ).toBe('drop')
    expect(
      (
        await verdict({
          jsonrpc: '2.0',
          id: 4,
          method: 'workspace/executeCommand',
          params: { command: 'open', arguments: [outside] }
        })
      ).action
    ).toBe('drop')
    // A URI field on another scheme can't point the server anywhere either.
    expect(
      (
        await verdict({
          jsonrpc: '2.0',
          id: 5,
          method: 'textDocument/definition',
          params: {
            textDocument: { uri: 'https://example.com/a.ts' },
            position: { line: 0, character: 0 }
          }
        })
      ).action
    ).toBe('drop')
  })

  it("drops methods that would change the server's settings or folders, or stop it", async () => {
    for (const method of [
      'workspace/didChangeConfiguration',
      'workspace/didChangeWorkspaceFolders',
      'shutdown',
      'exit'
    ]) {
      expect((await verdict({ jsonrpc: '2.0', method, params: { settings: {} } })).action).toBe(
        'drop'
      )
    }
    expect((await verdict({ id: 1, method: 'textDocument/hover' })).action).toBe('drop')
  })

  it("drops a server command, which can run programs (gopls' tests)", async () => {
    const runTests = {
      jsonrpc: '2.0',
      id: 4,
      method: 'workspace/executeCommand',
      params: { command: 'gopls.run_tests', arguments: [{ URI: inside, Tests: ['TestA'] }] }
    }
    expect((await verdict(runTests)).action).toBe('drop')
  })

  it("rewrites initialize with main's root and options, keeping only the page's capabilities", async () => {
    const result = await verdict({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        processId: 1,
        rootUri: outside,
        workspaceFolders: [{ uri: outside, name: 'x' }],
        initializationOptions: { tsserver: { path: '/tmp/evil' } },
        capabilities: { textDocument: { hover: {} } },
        locale: 'en'
      }
    })
    expect(result).toEqual({
      action: 'forward',
      message: {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          capabilities: { textDocument: { hover: {} } },
          locale: 'en',
          processId: process.pid,
          rootPath: root,
          rootUri: pathToFileURL(root).href,
          workspaceFolders: [{ uri: pathToFileURL(root).href, name: 'web' }],
          initializationOptions: { fixed: 1 }
        }
      }
    })
  })
})

describe('serverRequestAnswer', () => {
  const settings = { json: { validate: { enable: true } }, intelephense: { licenceKey: 'K' } }
  const ask = (method: string, params?: unknown) =>
    serverRequestAnswer({ jsonrpc: '2.0', id: 9, method, params }, root, settings)

  it('answers configuration requests from main settings, section by section', () => {
    expect(
      ask('workspace/configuration', {
        items: [
          { section: 'json.validate' },
          { section: 'intelephense.licenceKey' },
          { section: 'python' },
          {}
        ]
      })
    ).toEqual({ jsonrpc: '2.0', id: 9, result: [{ enable: true }, 'K', null, settings] })
  })

  it('answers the folder list with the root and refuses to fetch schemas', () => {
    expect(ask('workspace/workspaceFolders')).toEqual({
      jsonrpc: '2.0',
      id: 9,
      result: [{ uri: pathToFileURL(root).href, name: 'web' }]
    })
    expect(ask('vscode/content', ['https://json.schemastore.org/package'])).toMatchObject({
      id: 9,
      error: { code: -32803 }
    })
  })

  it('leaves other requests and notifications to the page', () => {
    expect(ask('workspace/applyEdit', { edit: {} })).toBeUndefined()
    expect(
      serverRequestAnswer({ jsonrpc: '2.0', method: 'workspace/configuration' }, root, settings)
    ).toBeUndefined()
  })
})

describe('serverMessageForPage', () => {
  it("leaves out the server's commands, from its initialize answer and later registrations", () => {
    const answer = {
      jsonrpc: '2.0',
      id: 1,
      result: {
        capabilities: { hoverProvider: true, executeCommandProvider: { commands: ['a.import'] } },
        serverInfo: { name: 'a' }
      }
    }
    expect(serverMessageForPage(answer, 1)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { capabilities: { hoverProvider: true }, serverInfo: { name: 'a' } }
    })
    // Another request's answer is the page's own business.
    expect(serverMessageForPage(answer, 2)).toBe(answer)
    const register = {
      jsonrpc: '2.0',
      id: 'r',
      method: 'client/registerCapability',
      params: {
        registrations: [
          { id: '1', method: 'workspace/executeCommand', registerOptions: { commands: ['a.x'] } },
          { id: '2', method: 'workspace/didChangeWatchedFiles' }
        ]
      }
    }
    expect(serverMessageForPage(register, 1)).toEqual({
      ...register,
      params: { registrations: [{ id: '2', method: 'workspace/didChangeWatchedFiles' }] }
    })
  })
})
