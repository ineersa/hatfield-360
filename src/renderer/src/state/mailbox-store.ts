import { create } from 'zustand'

type MailboxState = {
  /** The peer whose mailbox is open; null when the dialog is closed. */
  name: string | null
  /** What had focus before the dialog opened, to give it back on close. */
  returnFocus: HTMLElement | null
  /** Opens `name`'s mailbox; focus goes back to `returnFocus` on close, or to what has focus now. */
  open: (name: string, returnFocus?: HTMLElement | null) => void
  /** Opens `name`'s mailbox from a context menu; focus goes back to what the menu was opened on. */
  openFromMenu: (name: string) => void
  close: () => void
}

// A menu item runs once its menu has taken focus, so where the menu was opened is kept here.
let menuOrigin: HTMLElement | null = null
document.addEventListener(
  'contextmenu',
  (event) => {
    const focused = document.activeElement
    menuOrigin =
      (event.target instanceof Element
        ? event.target.closest<HTMLElement>('button, [tabindex]')
        : null) ?? (focused instanceof HTMLElement && focused !== document.body ? focused : null)
  },
  true
)

export const useMailboxStore = create<MailboxState>((set, get) => ({
  name: null,
  returnFocus: null,
  open: (name, returnFocus) => {
    // An explicit null means nowhere to go back to: the menu's own item will have gone.
    const focused = returnFocus === undefined ? document.activeElement : returnFocus
    set({ name, returnFocus: focused instanceof HTMLElement ? focused : null })
  },
  openFromMenu: (name) => get().open(name, menuOrigin),
  close: () => set({ name: null })
}))
