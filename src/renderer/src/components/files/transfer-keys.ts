import {
  type KeyPress,
  matchesShortcut,
  rendererPlatform,
  shortcutLabel
} from '@/lib/shortcut-keys'

const MOD = rendererPlatform === 'darwin' ? 'Command+' : 'Ctrl+'

/** The Files tree's Cut, Copy and Paste keys. */
const TRANSFER_KEYS = { cut: `${MOD}X`, copy: `${MOD}C`, paste: `${MOD}V` } as const

export type TransferAction = keyof typeof TRANSFER_KEYS

/** The tree action a key press asks for, or null. */
export function transferAction(event: KeyPress): TransferAction | null {
  for (const action of ['cut', 'copy', 'paste'] as const) {
    if (matchesShortcut(event, TRANSFER_KEYS[action])) return action
  }
  return null
}

/** An action's key, as menus show it. */
export const transferLabel = (action: TransferAction): string =>
  shortcutLabel(TRANSFER_KEYS[action], rendererPlatform)

/** A drag in the tree copies instead of moving while Ctrl, or Option on macOS, is held. */
export const isCopyDrag = (event: { ctrlKey: boolean; altKey: boolean }): boolean =>
  rendererPlatform === 'darwin' ? event.altKey : event.ctrlKey
