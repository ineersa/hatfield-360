import type { BrowserWindow } from 'electron'
import { LANGUAGE_SERVER_SETTINGS_CHANNELS } from '../../shared/language-server-settings-api'
import {
  followLanguageServerSettings,
  languageServerOverview,
  languageServersFile
} from '../language-servers/language-server-settings'
import { handleTrusted } from './trusted-ipc'

export function registerLanguageServerSettingsIpc(): void {
  handleTrusted(LANGUAGE_SERVER_SETTINGS_CHANNELS.get, () => languageServersFile.view())
  handleTrusted(LANGUAGE_SERVER_SETTINGS_CHANNELS.overview, () => languageServerOverview())
  handleTrusted(LANGUAGE_SERVER_SETTINGS_CHANNELS.openFile, () => languageServersFile.ensureFile())
  followLanguageServerSettings()
}

/** Opens language-servers.json in a window's editor (File → Preferences → Open Language Servers (JSON)). */
export async function showLanguageServersFile(window: BrowserWindow | null): Promise<void> {
  if (!window) throw new Error('No window to open language-servers.json in.')
  const file = await languageServersFile.ensureFile()
  window.webContents.send(LANGUAGE_SERVER_SETTINGS_CHANNELS.showFile, file)
}
