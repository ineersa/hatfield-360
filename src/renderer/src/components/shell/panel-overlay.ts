import { createContext, useContext } from 'react'

/** Hides a side panel shown over the main area; null while the panel sits beside it. */
export const PanelOverlayContext = createContext<(() => void) | null>(null)

/**
 * In a side panel shown over the main area, hides it so what was chosen there shows; null while
 * the panel sits beside the main area, which already shows it.
 */
export const usePanelOverlayDismiss = (): (() => void) | null => useContext(PanelOverlayContext)
