import type { Page } from '@playwright/test'
import type { SettingKey, Settings } from '../../src/shared/settings-api'

/**
 * Resolves once every settings change the page has asked main for is in settings.json. Main writes
 * the file one change at a time, in the order they come: once `key`, which the file already holds
 * at `value`, is written again unchanged, the earlier ones are written too.
 */
export async function settingsWritten<K extends SettingKey>(
  page: Page,
  key: K,
  value: Settings[K]
): Promise<void> {
  await page.evaluate(
    `window.desktop.updateSetting(${JSON.stringify(key)}, ${JSON.stringify(value)})`
  )
}
