import { tabLabels } from '../editor/editor-tab-labels'

export type PlacedTab = { id: string; label: string; cwd: string | null }

/**
 * Where each terminal is, in words that tell every one apart: its tab as the strip labels it (with
 * the parent folders of same-named folders), which of the tabs labelled alike it is, and its pane.
 * `tabs` are in strip order.
 */
export function terminalPlaces(
  tabs: readonly PlacedTab[],
  tabTerminals: Readonly<Record<string, readonly string[]>>
): Map<string, string> {
  const folders = tabLabels([...new Set(tabs.flatMap((tab) => (tab.cwd ? [tab.cwd] : [])))])
  const labelOf = (tab: PlacedTab): string => {
    const folder = tab.cwd ? folders.get(tab.cwd)?.folder : undefined
    return folder ? `${tab.label} · ${folder}` : tab.label
  }
  const alike = new Map<string, string[]>()
  for (const tab of tabs) alike.set(labelOf(tab), [...(alike.get(labelOf(tab)) ?? []), tab.id])
  const places = new Map<string, string>()
  for (const tab of tabs) {
    const label = labelOf(tab)
    const same = alike.get(label) ?? []
    const tabPart =
      same.length > 1 ? `${label} · tab ${same.indexOf(tab.id) + 1} of ${same.length}` : label
    const panes = tabTerminals[tab.id] ?? []
    panes.forEach((terminalId, index) =>
      places.set(
        terminalId,
        panes.length > 1 ? `${tabPart} · pane ${index + 1} of ${panes.length}` : tabPart
      )
    )
  }
  return places
}
