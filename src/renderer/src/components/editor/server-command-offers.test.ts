import { describe, expect, it } from 'vitest'
import { takeCommandOffers } from './server-command-offers'

describe('takeCommandOffers', () => {
  it("takes the commands out of the server's initialize answer", () => {
    expect(
      takeCommandOffers({
        jsonrpc: '2.0',
        id: 0,
        result: {
          capabilities: {
            hoverProvider: true,
            executeCommandProvider: {
              commands: ['intelephense.import.symbol', 'intelephense.phpdoc.add']
            }
          }
        }
      })
    ).toEqual({
      message: { jsonrpc: '2.0', id: 0, result: { capabilities: { hoverProvider: true } } },
      commands: ['intelephense.import.symbol', 'intelephense.phpdoc.add']
    })
  })

  it('takes command registrations and unregistrations out, keeping the others', () => {
    const watch = { id: 'w', method: 'workspace/didChangeWatchedFiles' }
    const command = {
      id: 'c',
      method: 'workspace/executeCommand',
      registerOptions: { commands: ['gopls.add_import'] }
    }
    expect(
      takeCommandOffers({
        jsonrpc: '2.0',
        id: 1,
        method: 'client/registerCapability',
        params: { registrations: [command, watch] }
      })
    ).toEqual({
      message: {
        jsonrpc: '2.0',
        id: 1,
        method: 'client/registerCapability',
        params: { registrations: [watch] }
      },
      commands: ['gopls.add_import']
    })
    expect(
      takeCommandOffers({
        jsonrpc: '2.0',
        id: 2,
        method: 'client/unregisterCapability',
        params: { unregisterations: [{ id: 'c', method: 'workspace/executeCommand' }] }
      })
    ).toEqual({
      message: {
        jsonrpc: '2.0',
        id: 2,
        method: 'client/unregisterCapability',
        params: { unregisterations: [] }
      },
      commands: []
    })
  })

  it('leaves other messages as they are', () => {
    const hover = { jsonrpc: '2.0', id: 3, result: { contents: 'text' } }
    expect(takeCommandOffers(hover)).toEqual({ message: hover, commands: [] })
  })
})
