// Ported from Orca (MIT, see THIRD_PARTY_NOTICES.md): pane-dom-creation.ts, pane-lifecycle.ts,
// pane-terminal-options.ts, terminal-fit/pane-fit.ts, pane-fit-measurability.ts,
// pane-fit-resize-observer.ts and terminal-rendering/pane-webgl-renderer.ts.
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ITerminalOptions } from '@xterm/xterm'
import type { ManagedPaneInternal, PaneManagerOptions } from './pane-manager-types'

/** Below this a pane is hidden or mid-layout; fitting would pin its shell to a two-column grid. */
const MIN_FIT_BOX = { width: 48, height: 24 }
/** Any real grid fits: a split dragged to its smallest still shows its prompt line. */
const MIN_FIT_GRID = { cols: 2, rows: 1 }

function defaultTerminalOptions(): ITerminalOptions {
  return {
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: 'block',
    // An outline marks the cursor of a pane without focus.
    cursorInactiveStyle: 'outline',
    scrollback: 10_000,
    scrollSensitivity: 1.15,
    fastScrollSensitivity: 5,
    // On macOS, non-US layouts compose characters such as @ and € with Option.
    macOptionIsMeta: false,
    macOptionClickForcesSelection: true,
    drawBoldTextInBrightColors: true
  }
}

/** A lucide icon drawn into a pane's own buttons, which live outside React. */
function setIcon(button: HTMLButtonElement, paths: readonly string[]): void {
  const svgNs = 'http://www.w3.org/2000/svg'
  const icon = document.createElementNS(svgNs, 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS(svgNs, 'path')
    path.setAttribute('d', d)
    icon.appendChild(path)
  }
  button.replaceChildren(icon)
}

/** The pane's close button: a lucide `x`, shown on hover while its tab has more than one pane. */
function createCloseButton(title: string, onClose: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'pane-close'
  button.setAttribute('aria-label', 'Close pane')
  button.title = title
  setIcon(button, ['M18 6 6 18', 'm6 6 12 12'])
  button.addEventListener('click', onClose)
  return button
}

/** Lucide `maximize-2` to zoom a split pane, `minimize-2` to restore its tab's splits. */
const ZOOM_ICONS = {
  zoom: ['M15 3h6v6', 'm21 3-7 7', 'm3 21 7-7', 'M9 21H3v-6'],
  unzoom: ['m14 10 7-7', 'M20 10h-6V4', 'm3 21 7-7', 'M4 14h6v6']
} as const

/** Shows whether the pane fills its tab: on hover while split, and always while zoomed. */
export function setZoomButton(button: HTMLButtonElement, zoomed: boolean): void {
  button.setAttribute('aria-label', zoomed ? 'Unzoom pane' : 'Zoom pane')
  button.setAttribute('aria-pressed', String(zoomed))
  setIcon(button, zoomed ? ZOOM_ICONS.unzoom : ZOOM_ICONS.zoom)
}

function createZoomButton(title: string | undefined, onZoom: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'pane-zoom'
  if (title) button.title = title
  setZoomButton(button, false)
  button.addEventListener('click', onZoom)
  return button
}

export function createPaneDom(
  id: number,
  options: PaneManagerOptions,
  onPointerDown: (id: number) => void,
  onClose: (id: number) => void,
  onZoom: (id: number) => void
): ManagedPaneInternal {
  const container = document.createElement('div')
  container.className = 'pane'
  container.dataset.paneId = String(id)
  container.dataset.testid = 'terminal-pane'
  const xtermContainer = document.createElement('div')
  xtermContainer.className = 'xterm-container'
  container.appendChild(xtermContainer)
  const zoomButton = createZoomButton(options.zoomPaneTitle, () => onZoom(id))
  container.appendChild(zoomButton)
  container.appendChild(createCloseButton(options.closePaneTitle, () => onClose(id)))

  const terminal = new Terminal({
    ...defaultTerminalOptions(),
    ...options.terminalOptions(),
    linkHandler: { activate: options.onLinkClick }
  })
  const pane: ManagedPaneInternal = {
    id,
    terminal,
    container,
    search: new SearchAddon(),
    xtermContainer,
    zoomButton,
    fitAddon: new FitAddon(),
    unicode11Addon: new Unicode11Addon(),
    webLinksAddon: new WebLinksAddon(options.onLinkClick),
    webglAddon: null,
    webglDisabledAfterContextLoss: false,
    gpuAcceleration: options.gpuAcceleration(),
    fitResizeObserver: null,
    pendingFitFrame: null,
    pointerDownHandler: () => onPointerDown(id)
  }
  container.addEventListener('pointerdown', () => pane.pointerDownHandler?.())
  return pane
}

function canMeasureForFit(pane: ManagedPaneInternal): boolean {
  const rect = pane.container.getBoundingClientRect()
  if (rect.width < MIN_FIT_BOX.width || rect.height < MIN_FIT_BOX.height) return false
  const dims = proposedDimensions(pane)
  return !!dims && dims.cols >= MIN_FIT_GRID.cols && dims.rows >= MIN_FIT_GRID.rows
}

function proposedDimensions(pane: ManagedPaneInternal): { cols: number; rows: number } | null {
  try {
    return pane.fitAddon.proposeDimensions() ?? null
  } catch {
    return null
  }
}

/** Fits the terminal to its pane, keeping the view at the bottom if it was there. */
export function safeFit(pane: ManagedPaneInternal): void {
  if (!canMeasureForFit(pane)) return
  const dims = proposedDimensions(pane)
  if (!dims || (dims.cols === pane.terminal.cols && dims.rows === pane.terminal.rows)) return
  const buffer = pane.terminal.buffer.active
  const atBottom = buffer.viewportY >= buffer.baseY
  try {
    pane.terminal.resize(dims.cols, dims.rows)
  } catch {
    return
  }
  if (atBottom) pane.terminal.scrollToBottom()
}

/** WebGL renders much faster than the DOM renderer; a lost GPU context falls back to the DOM for good. */
export function attachWebgl(pane: ManagedPaneInternal): void {
  if (pane.webglAddon || !pane.gpuAcceleration || pane.webglDisabledAfterContextLoss) return
  try {
    const addon = new WebglAddon()
    addon.onContextLoss(() => {
      pane.webglDisabledAfterContextLoss = true
      disposeWebgl(pane)
      pane.terminal.refresh(0, pane.terminal.rows - 1)
    })
    pane.terminal.loadAddon(addon)
    pane.webglAddon = addon
  } catch (error) {
    console.warn('WebGL terminal renderer unavailable, using the DOM renderer:', error)
    pane.webglAddon = null
  }
}

export function disposeWebgl(pane: ManagedPaneInternal): void {
  const addon = pane.webglAddon
  if (!addon) return
  pane.webglAddon = null
  try {
    addon.dispose()
  } catch {
    // Already torn down with a lost context.
  }
}

/** Opens xterm after the pane is in the document (xterm measures fonts on open). */
export function openTerminal(pane: ManagedPaneInternal): void {
  const { terminal } = pane
  terminal.open(pane.xtermContainer)
  terminal.loadAddon(pane.fitAddon)
  terminal.loadAddon(pane.webLinksAddon)
  terminal.loadAddon(pane.unicode11Addon)
  terminal.loadAddon(pane.search)
  // Unicode 11 widths before any output: xterm bakes widths into cells, and the default v6 table
  // mismeasures CJK, emoji and ZWJ sequences.
  terminal.unicode.activeVersion = '11'
  attachWebgl(pane)
  // Box changes (window resize, divider drag, a tab shown again) refit on the next frame.
  pane.fitResizeObserver = new ResizeObserver(() => scheduleFit(pane))
  pane.fitResizeObserver.observe(pane.container)
  scheduleFit(pane)
}

function scheduleFit(pane: ManagedPaneInternal): void {
  if (pane.pendingFitFrame !== null) return
  pane.pendingFitFrame = requestAnimationFrame(() => {
    pane.pendingFitFrame = null
    safeFit(pane)
  })
}

export function disposePane(pane: ManagedPaneInternal): void {
  if (pane.pendingFitFrame !== null) cancelAnimationFrame(pane.pendingFitFrame)
  pane.pendingFitFrame = null
  pane.fitResizeObserver?.disconnect()
  pane.fitResizeObserver = null
  pane.pointerDownHandler = null
  disposeWebgl(pane)
  for (const addon of [pane.search, pane.webLinksAddon, pane.unicode11Addon, pane.fitAddon]) {
    try {
      addon.dispose()
    } catch {
      // Already disposed with the terminal.
    }
  }
  try {
    pane.terminal.dispose()
  } catch {
    // Already disposed.
  }
}
