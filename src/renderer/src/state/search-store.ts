import { create } from 'zustand'
import { mainErrorMessage } from '@/lib/main-error-message'
import { focusedEditorSelection } from './editor-selection'
import { useShellLayoutStore } from './shell-layout-store'
import type { ReplaceFileOutcome, SearchFileResult, SearchQuery } from '../../../shared/search-api'

/** Typing pauses this long before a search starts, so each letter doesn't start one. */
const TYPING_PAUSE_MS = 200

/** `interrupted`: stopped by the panel closing; it runs again when the panel opens. */
type SearchStatus = 'idle' | 'searching' | 'done' | 'interrupted'

/** What the last replace did: occurrences replaced, in how many files, and the files it couldn't. */
export type ReplaceReport = {
  count: number
  files: number
  failures: { path: string; error: string }[]
}

type SearchState = {
  query: SearchQuery
  /** Counts searches; a new one starts with its first result active. */
  generation: number
  status: SearchStatus
  /** By path. */
  files: SearchFileResult[]
  /** More matches than the limit; only the first are shown. */
  limited: boolean
  error: string | null
  /** Changes when the search box, or the replace box, should take the keys and select its text. */
  focusRequest: number
  focusField: 'search' | 'replace'
  /** The query the shown results were found with, which a replace replaces their matches by. */
  searched: SearchQuery | null
  replaceShown: boolean
  replacement: string
  preserveCase: boolean
  replacing: boolean
  replaceReport: ReplaceReport | null
  /** Listens for results from main; returns the unsubscribe. */
  connect: () => () => void
  /** Changes the query and searches again. */
  setQuery: (change: Partial<SearchQuery>) => void
  /** Starts a search still waiting for a typing pause; false when none was waiting. */
  searchNow: () => boolean
  /**
   * Shows Find in Files with the search box focused: the editor's selection as the text, if any.
   * With `replace`, the replace box shows too, and takes the keys when there is text to search for.
   */
  findInFiles: (scope?: string[], replace?: boolean) => void
  setReplaceShown: (shown: boolean) => void
  setReplacement: (replacement: string) => void
  setPreserveCase: (preserveCase: boolean) => void
  /** Replaces matches `query` found with the replacement, then searches again. */
  replace: (files: SearchFileResult[], query: SearchQuery) => Promise<void>
  /** Stops the running search, to run again on `resume`. */
  cancel: () => void
  /** Runs a search the panel closing interrupted. */
  resume: () => void
  /** The workspace's folders changed: results from the old ones are dropped and the search runs again. */
  workspaceChanged: () => void
}

const EMPTY_QUERY: SearchQuery = {
  text: '',
  regex: false,
  matchCase: false,
  wholeWord: false,
  fileMask: '',
  includeNonProject: false,
  scope: []
}

/** `files` with `added` put in by path, as they stream in from main in no particular order. */
function mergeFiles(files: SearchFileResult[], added: SearchFileResult[]): SearchFileResult[] {
  return [...files, ...added].toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export const useSearchStore = create<SearchState>((set, get) => {
  let searchId = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const run = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    const { query } = get()
    searchId += 1
    set({ generation: searchId })
    if (query.text === '') {
      void window.desktop.cancelSearch()
      set({ status: 'idle', files: [], limited: false, error: null, searched: null })
      return
    }
    const id = searchId
    set({ status: 'searching', files: [], limited: false, error: null, searched: query })
    window.desktop.startSearch(id, query).catch((error: unknown) => {
      if (id === searchId) set({ status: 'done', error: mainErrorMessage(error) })
    })
  }

  return {
    query: EMPTY_QUERY,
    generation: 0,
    status: 'idle',
    files: [],
    limited: false,
    error: null,
    focusRequest: 0,
    focusField: 'search',
    searched: null,
    replaceShown: false,
    replacement: '',
    preserveCase: false,
    replacing: false,
    replaceReport: null,
    connect: () =>
      window.desktop.subscribeSearch((event) => {
        if (event.id !== searchId) return
        if (event.kind === 'results') {
          set((state) => ({ files: mergeFiles(state.files, event.files) }))
        } else {
          set({ status: 'done', limited: event.limited, error: event.error })
        }
      }),
    setQuery: (change) => {
      set((state) => ({ query: { ...state.query, ...change }, replaceReport: null }))
      if (timer) clearTimeout(timer)
      // Typed text and file masks wait for a pause; a toggled option searches at once.
      if (('text' in change || 'fileMask' in change) && get().query.text !== '')
        timer = setTimeout(run, TYPING_PAUSE_MS)
      else run()
    },
    searchNow: () => {
      if (!timer) return false
      clearTimeout(timer)
      run()
      return true
    },
    findInFiles: (scope = [], replace = false) => {
      const selected = focusedEditorSelection()
      useShellLayoutStore.getState().showPanel('search')
      const { query } = get()
      const changed =
        (selected !== null && selected !== query.text) || scope.length > 0 || query.scope.length > 0
      const text = selected ?? query.text
      set((state) => ({
        focusRequest: state.focusRequest + 1,
        focusField: replace && text !== '' ? 'replace' : 'search',
        replaceShown: state.replaceShown || replace,
        query: { ...state.query, text, scope }
      }))
      if (changed) run()
    },
    setReplaceShown: (replaceShown) => set({ replaceShown }),
    setReplacement: (replacement) => set({ replacement }),
    setPreserveCase: (preserveCase) => set({ preserveCase }),
    replace: async (targets, searched) => {
      const { replacement, preserveCase, replacing } = get()
      if (replacing || targets.length === 0) return
      set({ replacing: true, replaceReport: null })
      // The editor loads with the first file opened, never for the shell.
      const { replaceUnsavedText, unsavedText } =
        await import('@/components/editor/editor-documents')
      // A tab with unsaved changes is edited in place, never written behind its back.
      const sent = new Map<string, string>()
      const files = targets.map((file) => {
        const matches = file.matches.map(({ line, start, end }) => ({ line, start, end }))
        const text = unsavedText(file.path)
        if (text === null) return { path: file.path, matches }
        sent.set(file.path, text)
        return { path: file.path, matches, text }
      })
      let outcomes: ReplaceFileOutcome[]
      try {
        outcomes = await window.desktop.replaceInFiles({
          query: searched,
          replacement,
          preserveCase: preserveCase && !searched.regex,
          files
        })
      } catch (error) {
        outcomes = targets.map((file) => ({
          path: file.path,
          status: 'failed',
          error: mainErrorMessage(error)
        }))
      }
      const report: ReplaceReport = { count: 0, files: 0, failures: [] }
      for (const outcome of outcomes) {
        if (outcome.status === 'failed') {
          report.failures.push({ path: outcome.path, error: outcome.error })
        } else if (
          outcome.status === 'edited' &&
          !replaceUnsavedText(outcome.path, sent.get(outcome.path) ?? '', outcome.text)
        ) {
          report.failures.push({ path: outcome.path, error: 'It was edited while replacing.' })
        } else {
          report.count += outcome.count
          report.files += 1
        }
      }
      set({ replacing: false, replaceReport: report })
      run()
    },
    cancel: () => {
      if (timer) clearTimeout(timer)
      timer = null
      searchId += 1
      void window.desktop.cancelSearch()
      if (get().status === 'searching') set({ status: 'interrupted' })
    },
    resume: () => {
      if (get().status === 'interrupted') run()
    },
    workspaceChanged: () => {
      // A folder searched in may have left the workspace.
      set((state) => ({ query: { ...state.query, scope: [] } }))
      run()
    }
  }
})
