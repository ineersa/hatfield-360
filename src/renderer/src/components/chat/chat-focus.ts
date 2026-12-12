/** The chat panel's element, found by its attribute. */
const CHAT_PANEL = '[data-chat-panel]'

/** What had the keys before the chat took them, given back when Toggle Chat hides it. */
let before: HTMLElement | null = null

export function chatHasFocus(): boolean {
  return Boolean(document.activeElement?.closest(CHAT_PANEL))
}

/** Called as the keys move into the chat, with where they came from. */
export function rememberFocusBeforeChat(from: EventTarget | null): void {
  if (from instanceof HTMLElement && from.closest(CHAT_PANEL)) return
  before = from instanceof HTMLElement ? from : null
}

/** Gives the keys back to what had them before the chat, or to no one if that is gone. */
export function returnFocusFromChat(): void {
  if (before?.isConnected) before.focus()
  if (chatHasFocus() && document.activeElement instanceof HTMLElement) document.activeElement.blur()
}
