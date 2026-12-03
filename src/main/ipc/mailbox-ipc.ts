import { BrowserWindow } from 'electron'
import { MAILBOX_CHANNELS } from '../../shared/mailbox-api'
import { agentMailServer } from '../agent-mail/agent-mail-server'
import { handleTrusted } from './trusted-ipc'

const PEER_NAME = /^[a-z0-9-]{1,64}$/

export function registerMailboxIpc(): void {
  handleTrusted(MAILBOX_CHANNELS.read, (_event, name) => {
    if (typeof name !== 'string' || !PEER_NAME.test(name)) throw new Error('Expected a peer name')
    return agentMailServer.mailbox(name)
  })
  agentMailServer.onMailboxChanged((name) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(MAILBOX_CHANNELS.changed, name)
    }
  })
}
