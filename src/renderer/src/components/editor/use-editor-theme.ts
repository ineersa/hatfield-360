import { useEffect, useState, useSyncExternalStore } from 'react'
import { useEditorScheme } from '@/lib/editor-scheme'
import { useSettingsStore } from '@/state/settings-store'
import { editorColorTheme, type MenuColors } from './editor-color-theme'
import { setColorTheme } from './monaco-environment'

/** The page's app theme (`data-theme`), which changes after the editor's own effects run. */
function subscribeAppTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}
const appThemeId = (): string | undefined => document.documentElement.dataset.theme

/** The current app theme's popup colours, read from its stylesheet. */
function menuColors(): MenuColors {
  const style = getComputedStyle(document.documentElement)
  const role = (name: string): string => style.getPropertyValue(`--${name}`).trim()
  return {
    background: role('popover'),
    foreground: role('popover-foreground'),
    border: role('popover-border'),
    selection: role('popover-selection'),
    selectionForeground: role('popover-selection-foreground'),
    separator: role('separator')
  }
}

/**
 * Sets the editor colour scheme from Settings, in the app theme's colours: one theme for all
 * editors. True once it is set, so an editor is never shown in Monaco's own colours first.
 */
export function useEditorTheme(): boolean {
  const themeId = useSettingsStore((state) => state.values['editor.colorTheme'])
  const scheme = useEditorScheme(themeId)
  const appTheme = useSyncExternalStore(subscribeAppTheme, appThemeId)
  const [themed, setThemed] = useState(false)
  useEffect(() => {
    if (!scheme) return undefined
    let current = true
    setColorTheme(
      `${themeId} (${appTheme ?? 'default'})`,
      editorColorTheme(scheme, menuColors())
    ).then(
      () => current && setThemed(true),
      (error: unknown) => console.error('Setting the editor theme failed:', error)
    )
    return () => {
      current = false
    }
  }, [scheme, themeId, appTheme])
  return themed
}
