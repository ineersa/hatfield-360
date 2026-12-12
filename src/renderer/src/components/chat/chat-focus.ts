/** The chat panel's element, found by its attribute. */
const CHAT_PANEL = '[data-chat-panel]'

/** What had the keys before the chat took them, given back when Toggle Chat hides it. */
let before: HTMLElement | null = null

export function chatHasFocus(): boolean {
  return Boolean(document.activeElement?.closest(CHAT_PANEL))
}

/** The chat's own popups (its pickers' lists, its questions) and other dialogs, outside its panel. */
const POPUP = '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"]'

/**
 * Called as the keys move into the chat, with where they came from. Keys coming back from a
 * popup or from another window keep what had them before.
 */
export function rememberFocusBeforeChat(from: EventTarget | null): void {
  if (!(from instanceof HTMLElement) || from.closest(CHAT_PANEL) || from.closest(POPUP)) return
  before = from
}

/** What had the keys when a question (New Chat, another folder) opened, given back on Cancel. */
let beforeQuestion: HTMLElement | null = null

/** Called as a question opens, before it takes the keys; a popup's item or the page counts as nothing. */
export function rememberFocusBeforeQuestion(): void {
  const active = document.activeElement
  beforeQuestion =
    active instanceof HTMLElement && active !== document.body && !active.closest(POPUP)
      ? active
      : null
}

/** What had the keys when the question opened, if it is still there; forgets it. */
export function takeFocusBeforeQuestion(): HTMLElement | null {
  const element = beforeQuestion
  beforeQuestion = null
  return element?.isConnected ? element : null
}

/** Gives the keys back to what had them before the chat, or to no one if that is gone. */
export function returnFocusFromChat(): void {
  if (before?.isConnected) before.focus()
  if (chatHasFocus() && document.activeElement instanceof HTMLElement) document.activeElement.blur()
}
