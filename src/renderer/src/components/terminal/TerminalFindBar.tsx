import type { ISearchOptions } from '@xterm/addon-search'
import { ArrowDown, ArrowUp, CaseSensitive, Regex, WholeWord, X } from 'lucide-react'
import { type RefObject, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { PanelHeaderButton } from '@/components/shell/PanelHeaderButton'
import { cn } from '@/lib/class-names'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { terminalPalette } from '@/lib/terminal-theme'
import { useSettingsStore } from '@/state/settings-store'
import type { TerminalThemeId } from '../../../../shared/settings-api'

/** xterm's search decorations take `#rrggbb` only; a terminal theme colour may carry alpha. */
const opaque = (color: string): string => color.slice(0, 7)

type Results = { index: number; count: number }

type Query = { text: string; caseSensitive: boolean; wholeWord: boolean; regex: boolean }

type Toggles = Omit<Query, 'text'>

/** Searches from the current match; false when a regex still being typed doesn't compile. */
function search(
  pane: ManagedPane,
  query: string,
  options: ISearchOptions,
  direction: 'next' | 'previous'
): boolean {
  try {
    if (direction === 'next') pane.search.findNext(query, options)
    else pane.search.findPrevious(query, options)
    return true
  } catch {
    pane.search.clearDecorations()
    return false
  }
}

function searchOptions(toggles: Toggles, colorTheme: TerminalThemeId): ISearchOptions {
  const palette = terminalPalette(colorTheme)
  return {
    ...toggles,
    decorations: {
      matchBackground: opaque(palette.selection),
      matchOverviewRuler: opaque(palette.selection),
      activeMatchBackground: opaque(palette.selection),
      activeMatchBorder: opaque(palette.yellow),
      activeMatchColorOverviewRuler: opaque(palette.yellow)
    }
  }
}

function resultsLabel(results: Results | null, query: string, invalid: boolean): string {
  if (invalid) return 'Invalid regex'
  if (!query) return ''
  if (!results || results.count === 0) return 'No results'
  // The addon stops counting at its highlight limit and then reports no index.
  return results.index < 0
    ? `${results.count}+ results`
    : `${results.index + 1} of ${results.count}`
}

/**
 * Searches one pane's scrollback (Find in Terminal), drawn in the pane's top corner. Its input
 * takes the keys when it opens; `inputRef` lets the shortcut pressed again take them back.
 */
export function TerminalFindBar({
  pane,
  inputRef,
  onClose
}: {
  pane: ManagedPane
  inputRef: RefObject<HTMLInputElement | null>
  onClose: () => void
}): React.JSX.Element {
  const [query, setQuery] = useState<Query>({
    text: '',
    caseSensitive: false,
    wholeWord: false,
    regex: false
  })
  const [results, setResults] = useState<Results | null>(null)
  const [invalid, setInvalid] = useState(false)
  const colorTheme = useSettingsStore((state) => state.values['terminal.colorTheme'])

  const find = (
    { text, ...toggles }: Query,
    direction: 'next' | 'previous',
    incremental = false
  ): void => {
    if (!text) {
      pane.search.clearDecorations()
      pane.terminal.clearSelection()
      setResults(null)
      setInvalid(false)
      return
    }
    const options = { ...searchOptions(toggles, colorTheme), incremental }
    const compiles = search(pane, text, options, direction)
    setInvalid(!compiles)
    if (!compiles) setResults(null)
  }

  // Searching as the text or an option changes keeps the match under the cursor while it still fits.
  const change = (patch: Partial<Query>): void => {
    const next = { ...query, ...patch }
    setQuery(next)
    // The addon records new options before comparing them, so it would keep the old highlights.
    if (!('text' in patch)) pane.search.clearDecorations()
    find(next, 'next', true)
  }

  useEffect(() => {
    const subscription = pane.search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setResults({ index: resultIndex, count: resultCount })
    )
    return () => {
      subscription.dispose()
      // A closed pane took its terminal and search with it.
      if (pane.container.isConnected) pane.search.clearDecorations()
    }
  }, [pane])

  // Opened by Find in Terminal, which means to type the text next.
  useEffect(() => inputRef.current?.focus(), [inputRef])

  return createPortal(
    <div
      role="search"
      aria-label="Find in terminal"
      className="pane-find flex items-center gap-0.5 rounded-component border border-popover-border bg-popover p-0.5 text-popover-foreground"
    >
      <div className="flex h-control items-center gap-0.5 rounded-component border border-input-border bg-input pr-0.5 focus-within:ring-2 focus-within:ring-ring">
        <input
          ref={inputRef}
          aria-label="Find in terminal"
          aria-invalid={invalid || undefined}
          placeholder="Find"
          spellCheck={false}
          value={query.text}
          onChange={(event) => change({ text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              find(query, event.shiftKey ? 'previous' : 'next')
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            }
          }}
          className="h-full w-48 min-w-0 bg-transparent px-2 type-body text-input-foreground outline-none"
        />
        <PanelHeaderButton
          label="Match Case"
          pressed={query.caseSensitive}
          onClick={() => change({ caseSensitive: !query.caseSensitive })}
        >
          <CaseSensitive className="size-4" aria-hidden />
        </PanelHeaderButton>
        <PanelHeaderButton
          label="Words"
          pressed={query.wholeWord}
          onClick={() => change({ wholeWord: !query.wholeWord })}
        >
          <WholeWord className="size-4" aria-hidden />
        </PanelHeaderButton>
        <PanelHeaderButton
          label="Regex"
          pressed={query.regex}
          onClick={() => change({ regex: !query.regex })}
        >
          <Regex className="size-4" aria-hidden />
        </PanelHeaderButton>
      </div>
      <span
        role="status"
        data-testid="terminal-find-results"
        className={cn(
          'type-hint min-w-16 px-1 text-center whitespace-nowrap',
          invalid && 'text-error'
        )}
      >
        {resultsLabel(results, query.text, invalid)}
      </span>
      <PanelHeaderButton
        label="Previous Match"
        tip="Previous Match (Shift+Enter)"
        disabled={!query.text || invalid}
        onClick={() => find(query, 'previous')}
      >
        <ArrowUp className="size-4" aria-hidden />
      </PanelHeaderButton>
      <PanelHeaderButton
        label="Next Match"
        tip="Next Match (Enter)"
        disabled={!query.text || invalid}
        onClick={() => find(query, 'next')}
      >
        <ArrowDown className="size-4" aria-hidden />
      </PanelHeaderButton>
      <PanelHeaderButton label="Close Find" tip="Close (Escape)" onClick={onClose}>
        <X className="size-4" aria-hidden />
      </PanelHeaderButton>
    </div>,
    pane.container
  )
}
