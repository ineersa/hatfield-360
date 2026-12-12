import { CancellationTokenSource } from 'vscode-languageclient/browser'
import { create } from 'zustand'
import { findWorkspaceSymbols } from '@/components/editor/language-clients'
import { mainErrorMessage } from '@/lib/main-error-message'
import { focusedEditorSelection } from './editor-selection'
import { useEditorTabStore } from './editor-tab-store'
import { useShellLayoutStore } from './shell-layout-store'
import type { FileHit, SearchEverywhereKind } from '../../../shared/search-everywhere-api'
import { rankSymbols, type SymbolHit } from '../../../shared/workspace-symbol-hits'

type SearchEverywhereState = {
  open: boolean
  kind: SearchEverywhereKind
  query: string
  files: FileHit[]
  symbols: SymbolHit[]
  /** The symbols' files Go to File doesn't list (git-ignored, dependencies, outside the workspace). */
  unlisted: ReadonlySet<string>
  /** The recent files Go to File lists (not deleted, ignored or outside the workspace), as last checked. */
  recent: ReadonlySet<string>
  /** Whether results for `query` are still coming. */
  searching: boolean
  error: string | null
  /** Opens the popup on `kind`, searching for the editor's selection if any, else what was typed last. */
  show: (kind: SearchEverywhereKind) => void
  close: () => void
  setKind: (kind: SearchEverywhereKind) => void
  setQuery: (query: string) => void
  /** Gives the keys back to what had them when the popup opened. */
  returnFocus: () => void
  /** Closes the popup and opens the file, at the symbol's line when it is one. */
  choose: (hit: { path: string; line: number | null; column: number | null }) => void
}

/** Typing pauses this long before the language servers are asked, as Find in Files waits too. */
const SYMBOL_TYPING_PAUSE_MS = 150

const wantsFiles = (kind: SearchEverywhereKind): boolean => kind === 'all' || kind === 'files'

export const useSearchEverywhereStore = create<SearchEverywhereState>((set, get) => {
  let generation = 0
  let symbolRequests: CancellationTokenSource | null = null
  let focusedBefore: HTMLElement | null = null

  let symbolTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * Looks `query` up again: files in main, symbols in the running language servers. Typing waits
   * for a pause before asking the servers, so each letter doesn't send them a workspace/symbol.
   */
  const run = (typing = false): void => {
    const id = ++generation
    symbolRequests?.cancel()
    symbolRequests = null
    if (symbolTimer) clearTimeout(symbolTimer)
    symbolTimer = null
    const { query, kind, open } = get()
    if (!open || query.trim() === '') {
      set({ files: [], symbols: [], unlisted: new Set(), searching: false, error: null })
      if (open && wantsFiles(kind)) {
        const paths = useEditorTabStore.getState().recentFiles
        window.desktop
          .findUnlistedPaths(paths)
          .then((unlisted) => {
            if (id === generation)
              set({ recent: new Set(paths.filter((path) => !unlisted.includes(path))) })
          })
          .catch((error: unknown) => {
            if (id === generation) set({ error: mainErrorMessage(error) })
          })
      }
      return
    }
    const current = (): boolean => id === generation
    const files = wantsFiles(kind)
      ? window.desktop.findWorkspaceFiles(query).then((hits) => {
          if (current()) set({ files: hits })
        })
      : Promise.resolve(set({ files: [] }))
    let symbols: Promise<void> = Promise.resolve(set({ symbols: [] }))
    if (kind !== 'files') {
      const requests = new CancellationTokenSource()
      symbolRequests = requests
      const paused = typing
        ? new Promise<void>((resolve) => {
            symbolTimer = setTimeout(resolve, SYMBOL_TYPING_PAUSE_MS)
          })
        : Promise.resolve()
      symbols = paused.then(async () => {
        if (!current()) return
        const lists = await findWorkspaceSymbols(query, requests.token)
        if (!current()) return
        const ranked = rankSymbols(query, lists, kind === 'classes')
        set({ symbols: ranked })
        const unlisted = await window.desktop.findUnlistedPaths([
          ...new Set(ranked.map((hit) => hit.path))
        ])
        if (current()) set({ unlisted: new Set(unlisted) })
      })
    }
    set({ searching: true, error: null })
    Promise.all([files, symbols])
      .catch((error: unknown) => {
        if (current()) set({ error: mainErrorMessage(error) })
      })
      .finally(() => {
        if (current()) set({ searching: false })
      })
  }

  return {
    open: false,
    kind: 'all',
    query: '',
    files: [],
    symbols: [],
    unlisted: new Set(),
    recent: new Set(),
    searching: false,
    error: null,
    show: (kind) => {
      if (!get().open)
        focusedBefore =
          document.activeElement instanceof HTMLElement ? document.activeElement : null
      const selected = focusedEditorSelection()?.trim()
      // Files opened or deleted since the last check show once checked again.
      const recent = get().open ? {} : { recent: new Set<string>() }
      set({ open: true, kind, ...recent, ...(selected ? { query: selected } : {}) })
      run()
    },
    close: () => {
      set({ open: false })
      run()
    },
    setKind: (kind) => {
      set({ kind })
      run()
    },
    setQuery: (query) => {
      set({ query })
      run(true)
    },
    returnFocus: () => {
      if (focusedBefore?.isConnected) focusedBefore.focus()
      focusedBefore = null
    },
    choose: ({ path, line, column }) => {
      set({ open: false })
      run()
      useShellLayoutStore.getState().showFiles()
      const start = column === null ? 0 : column - 1
      useEditorTabStore.getState().open(path, { line, start, end: start, focus: true })
    }
  }
})
