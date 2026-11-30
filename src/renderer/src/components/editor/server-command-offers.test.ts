import { describe, expect, it } from 'vitest'
import { STATIC_COMMANDS, takeCommandOffers } from './server-command-offers'

const initializeAnswer = {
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
}

describe('takeCommandOffers', () => {
  it("takes the commands out of the server's initialize answer", () => {
    expect(takeCommandOffers(initializeAnswer, 0)).toEqual({
      message: { jsonrpc: '2.0', id: 0, result: { capabilities: { hoverProvider: true } } },
      offers: {
        registered: [
          {
            id: STATIC_COMMANDS,
            commands: ['intelephense.import.symbol', 'intelephense.phpdoc.add']
          }
        ],
        unregistered: []
      }
    })
  })

  it('leaves another answer that has capabilities as it is', () => {
    expect(takeCommandOffers(initializeAnswer, 7)).toEqual({
      message: initializeAnswer,
      offers: { registered: [], unregistered: [] }
    })
  })

  it('takes command registrations and unregistrations out by id, keeping the others', () => {
    const watch = { id: 'w', method: 'workspace/didChangeWatchedFiles' }
    const command = {
      id: 'c',
      method: 'workspace/executeCommand',
      registerOptions: { commands: ['gopls.add_import'] }
    }
    expect(
      takeCommandOffers(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'client/registerCapability',
          params: { registrations: [command, watch] }
        },
        0
      )
    ).toEqual({
      message: {
        jsonrpc: '2.0',
        id: 1,
        method: 'client/registerCapability',
        params: { registrations: [watch] }
      },
      offers: { registered: [{ id: 'c', commands: ['gopls.add_import'] }], unregistered: [] }
    })
    expect(
      takeCommandOffers(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'client/unregisterCapability',
          params: {
            unregisterations: [
              { id: 'c', method: 'workspace/executeCommand' },
              { id: 'w', method: 'workspace/didChangeWatchedFiles' }
            ]
          }
        },
        0
      )
    ).toEqual({
      message: {
        jsonrpc: '2.0',
        id: 2,
        method: 'client/unregisterCapability',
        params: { unregisterations: [{ id: 'w', method: 'workspace/didChangeWatchedFiles' }] }
      },
      offers: { registered: [], unregistered: ['c'] }
    })
  })

  it('leaves other messages as they are', () => {
    const hover = { jsonrpc: '2.0', id: 3, result: { contents: 'text' } }
    expect(takeCommandOffers(hover, 0)).toEqual({
      message: hover,
      offers: { registered: [], unregistered: [] }
    })
  })
})
