/**
 * A key press the list leaves alone: already handled, modified, composing text, or in a field,
 * menu or dialog (portalled ones included) that has its own use for it.
 */
export function keyKeptByControl(event: React.KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.target instanceof Element &&
      event.target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="dialog"], [role="listbox"]'
      ) !== null)
  )
}

/** The header of the nearest row around `from` whose details are open and can be closed. */
function openRowHeader(from: Element, root: Element): HTMLButtonElement | null {
  for (
    let row = from.closest('[data-row]');
    row !== null && root.contains(row);
    row = row.parentElement?.closest('[data-row]') ?? null
  ) {
    // A row's own header comes before its details, and so before any nested row's.
    const header = row.querySelector<HTMLButtonElement>('[data-row-header]')
    if (header?.getAttribute('aria-expanded') === 'true' && !header.disabled) return header
  }
  return null
}

/**
 * Keys of a list of expandable rows (each `data-row`, its toggle `data-row-header="<kind>"`): Up
 * and Down move between the headers of one kind shown, Escape closes the nearest open row and
 * puts focus back on its header. Enter and Space toggle a header as any button; keys in a row's
 * other controls stay theirs.
 */
export function onRowListKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
  const { target, currentTarget: root } = event
  if (keyKeptByControl(event) || !(target instanceof HTMLElement)) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const kind = target.dataset['rowHeader']
    if (kind === undefined) return
    const peers = [
      ...root.querySelectorAll<HTMLButtonElement>(`[data-row-header="${kind}"]`)
    ].filter((each) => !each.disabled)
    const at = peers.findIndex((each) => each === target)
    peers[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
  } else if (event.key === 'Escape') {
    const header = openRowHeader(target, root)
    if (header === null) return
    // Focus first: the details it may be in are gone once the row closes.
    header.focus()
    header.click()
  } else return
  event.preventDefault()
}
