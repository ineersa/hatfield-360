import {
  ALargeSmall,
  CaseSensitive,
  ChevronRight,
  PackageOpen,
  Regex,
  Replace,
  ReplaceAll,
  RotateCw,
  WholeWord,
  X
} from 'lucide-react'
import { FileResultMenu } from './FileResultMenu'
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { separatorOf } from '@/components/editor/editor-tab-labels'
import { FileTreeIcon } from '@/components/icons/FileTreeIcon'
import { HidePanelButton } from '@/components/shell/HidePanelButton'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { appShortcutLabel } from '@/lib/keymap-match'
import { useEditorTabStore } from '@/state/editor-tab-store'
import { useKeymapStore } from '@/state/keymap-store'
import { type ReplaceReport, useSearchStore } from '@/state/search-store'
import { folderLabel, useNamedFolders } from '@/components/search/workspace-folder-label'
import {
  SEARCH_MATCH_LIMIT,
  type SearchFileResult,
  type SearchMatch,
  type SearchQuery
} from '../../../../shared/search-api'

const fileName = (path: string): string => path.slice(path.lastIndexOf(separatorOf(path)) + 1)

/** A match's line without its indent, the match highlighted. */
function MatchText({ match }: { match: SearchMatch }): React.JSX.Element {
  const { text, textStart } = match
  const start = match.start - textStart
  const end = match.end - textStart
  const indent = Math.min(text.length - text.trimStart().length, start)
  return (
    <span className="min-w-0 flex-1 truncate whitespace-pre">
      {textStart > 0 ? '…' : ''}
      {text.slice(indent, start)}
      <mark className="rounded-component bg-search-match text-foreground">
        {text.slice(start, end)}
      </mark>
      {text.slice(end)}
    </span>
  )
}

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`

/** What the last replace did, and why any file was left as it was. */
function ReplaceSummary({ report }: { report: ReplaceReport }): React.JSX.Element {
  const { count, files, failures } = report
  return (
    <div role="status" aria-label="Replace result" className="type-hint flex flex-col gap-0.5">
      <p className="break-words">
        {count === 0
          ? 'Nothing was replaced'
          : `Replaced ${plural(count, 'occurrence', 'occurrences')} in ${plural(files, 'file', 'files')}`}
        {failures.length > 0
          ? `; couldn't replace in ${plural(failures.length, 'file', 'files')}:`
          : ''}
      </p>
      {failures.map((failure) => (
        <p key={failure.path} title={failure.path} className="break-words text-error">
          {fileName(failure.path)}: {failure.error}
        </p>
      ))}
    </div>
  )
}

function OptionButton({
  label,
  pressed,
  disabled = false,
  onClick,
  children
}: {
  label: string
  /** Null for an action rather than a toggle. */
  pressed: boolean | null
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed ?? undefined}
          disabled={disabled}
          // A result row's buttons act on the row's match without opening it.
          onClick={(event) => {
            event.stopPropagation()
            onClick()
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className={cn(
            'flex size-small-icon-button shrink-0 items-center justify-center rounded-button text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40',
            pressed && 'bg-selection-inactive text-foreground'
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

const optionId = (index: number): string => `search-result-${index}`

/** Find in Files: a text or regex search over the workspace folders, results grouped by file. */
export function SearchPanel(): React.JSX.Element {
  const query = useSearchStore((state) => state.query)
  const status = useSearchStore((state) => state.status)
  const files = useSearchStore((state) => state.files)
  const limited = useSearchStore((state) => state.limited)
  const error = useSearchStore((state) => state.error)
  const focusRequest = useSearchStore((state) => state.focusRequest)
  const focusField = useSearchStore((state) => state.focusField)
  const searched = useSearchStore((state) => state.searched)
  const replaceShown = useSearchStore((state) => state.replaceShown)
  const replacement = useSearchStore((state) => state.replacement)
  const preserveCase = useSearchStore((state) => state.preserveCase)
  const replacing = useSearchStore((state) => state.replacing)
  const replaceReport = useSearchStore((state) => state.replaceReport)
  const setReplaceShown = useSearchStore((state) => state.setReplaceShown)
  const setReplacement = useSearchStore((state) => state.setReplacement)
  const setPreserveCase = useSearchStore((state) => state.setPreserveCase)
  const replace = useSearchStore((state) => state.replace)
  const setQuery = useSearchStore((state) => state.setQuery)
  const searchNow = useSearchStore((state) => state.searchNow)
  const cancel = useSearchStore((state) => state.cancel)
  const resume = useSearchStore((state) => state.resume)
  const openFile = useEditorTabStore((state) => state.open)
  const keymap = useKeymapStore((state) => state.shell)
  const shortcut = appShortcutLabel(keymap, 'find-in-files')
  const replaceShortcut = appShortcutLabel(keymap, 'replace-in-files')
  const input = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  // Replace All over more than one file, waiting for the user to confirm it.
  const [confirming, setConfirming] = useState<{
    files: SearchFileResult[]
    query: SearchQuery
  } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const generation = useSearchStore((state) => state.generation)
  const [chosen, setChosen] = useState({ generation: 0, index: 0 })
  // Each search starts at its first result.
  const active = chosen.generation === generation ? chosen.index : 0
  const setActive = (index: number): void => setChosen({ generation, index })

  const namedFolders = useNamedFolders()
  // Files whose matches are folded away, for this search only.
  const [folded, setFolded] = useState({ generation: 0, paths: new Set<string>() })
  const collapsed = folded.generation === generation ? folded.paths : new Set<string>()
  const shownIn = (paths: ReadonlySet<string>) =>
    files.flatMap((file) =>
      paths.has(file.path) ? [] : file.matches.map((match) => ({ file, match }))
    )
  const shownMatches = (file: SearchFileResult): SearchMatch[] =>
    collapsed.has(file.path) ? [] : file.matches
  /** Every shown match in list order, with the file it is in. */
  const matches = shownIn(collapsed)
  // The selected match stays selected; folded away, the next shown match after its file takes over.
  const toggleFile = (path: string): void => {
    const paths = new Set(collapsed)
    if (!paths.delete(path)) paths.add(path)
    const current = matches[active]
    const shown = shownIn(paths)
    let index = current ? shown.findIndex((entry) => entry.match === current.match) : 0
    if (index < 0 && current) {
      const after = files.indexOf(current.file)
      index = shown.findIndex((entry) => files.indexOf(entry.file) > after)
      if (index < 0) index = shown.length - 1
    }
    setFolded({ generation, paths })
    setChosen({ generation, index: Math.max(0, index) })
  }
  /** Where each file's first shown match is in `matches`. */
  const firstIndex: number[] = []
  let shownSoFar = 0
  for (const file of files) {
    firstIndex.push(shownSoFar)
    shownSoFar += shownMatches(file).length
  }
  const count = files.reduce((total, file) => total + file.matches.length, 0)
  // Only finished results: a replace never acts on a search still streaming in.
  const canReplace = status === 'done' && searched !== null && !replacing && count > 0
  /** Replaces matches of the shown results, by the query that found them. */
  const replaceIn = (targets: SearchFileResult[]): void => {
    if (searched !== null) void replace(targets, searched)
  }
  const replaceAll = (): void => {
    if (searched === null) return
    if (files.length > 1) setConfirming({ files, query: searched })
    else replaceIn(files)
  }
  const confirmFiles = confirming?.files ?? []
  const confirmCount = confirmFiles.reduce((total, file) => total + file.matches.length, 0)

  useEffect(() => {
    if (focusRequest === 0) return
    const field = focusField === 'replace' ? replaceInput.current : input.current
    field?.focus()
    field?.select()
  }, [focusRequest, focusField])
  // A search still running when the panel closes stops, and runs again when it opens.
  useEffect(() => {
    resume()
    return cancel
  }, [cancel, resume])
  useEffect(() => {
    list.current?.querySelector(`#${optionId(active)}`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const open = (index: number, focus: boolean): void => {
    const target = matches[index]
    if (!target) return
    setActive(index)
    const { line, start, end } = target.match
    openFile(target.file.path, { line, start, end, focus })
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // A row's focused button takes its own Enter and Space.
    if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' '))
      return
    const step =
      event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowUp'
          ? -1
          : event.key === 'PageDown'
            ? 10
            : event.key === 'PageUp'
              ? -10
              : 0
    if (step !== 0) {
      event.preventDefault()
      if (event.key === 'ArrowUp' && active === 0) {
        input.current?.focus()
        return
      }
      setActive(Math.max(0, Math.min(active + step, matches.length - 1)))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : Math.max(0, matches.length - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(active, true)
    }
  }

  const summary =
    status === 'idle'
      ? null
      : status === 'searching' && count === 0
        ? 'Searching…'
        : count === 0
          ? 'No matches'
          : `${limited ? `${SEARCH_MATCH_LIMIT}+` : count} ${count === 1 ? 'match' : 'matches'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}${status === 'searching' ? '…' : ''}${limited ? `: only the first ${SEARCH_MATCH_LIMIT} are shown` : ''}`

  return (
    <>
      <div className="flex h-panel-header shrink-0 items-center gap-1 pt-1 pr-2 pl-4">
        <h2 className="type-panel-title flex-1 truncate">Find in Files</h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Search Again"
              disabled={query.text === ''}
              onClick={() => setQuery({})}
              className="flex size-icon-button items-center justify-center rounded-button text-muted-foreground enabled:hover:bg-hover enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40"
            >
              <RotateCw className="size-4.5" strokeWidth={1.75} aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Search Again</TooltipContent>
        </Tooltip>
        <HidePanelButton view="search" />
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-2">
        <div className="flex gap-0.5">
          <button
            type="button"
            aria-label="Replace"
            aria-expanded={replaceShown}
            onClick={() => setReplaceShown(!replaceShown)}
            className="flex h-control w-4 shrink-0 items-center justify-center rounded-button text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ChevronRight className={cn('size-4', replaceShown && 'rotate-90')} aria-hidden />
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex h-control items-center gap-0.5 rounded-component border border-input-border bg-input pr-1 focus-within:ring-2 focus-within:ring-ring">
              <input
                ref={input}
                aria-label="Search text"
                placeholder={shortcut ? `Search (${shortcut})` : 'Search'}
                spellCheck={false}
                value={query.text}
                onChange={(event) => setQuery({ text: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown' && count > 0) {
                    event.preventDefault()
                    list.current?.focus()
                  } else if (event.key === 'Enter') {
                    event.preventDefault()
                    // Results of text still being typed are stale: Enter searches for it instead.
                    if (!searchNow()) open(active, true)
                  }
                }}
                className="h-full min-w-0 flex-1 bg-transparent px-2 text-input-foreground outline-none"
              />
              <OptionButton
                label="Match Case"
                pressed={query.matchCase}
                onClick={() => setQuery({ matchCase: !query.matchCase })}
              >
                <CaseSensitive className="size-4" aria-hidden />
              </OptionButton>
              <OptionButton
                label="Words"
                pressed={query.wholeWord}
                onClick={() => setQuery({ wholeWord: !query.wholeWord })}
              >
                <WholeWord className="size-4" aria-hidden />
              </OptionButton>
              <OptionButton
                label="Regex"
                pressed={query.regex}
                onClick={() => setQuery({ regex: !query.regex })}
              >
                <Regex className="size-4" aria-hidden />
              </OptionButton>
            </div>
            {replaceShown ? (
              <div className="flex items-center gap-1">
                <div className="flex h-control min-w-0 flex-1 items-center gap-0.5 rounded-component border border-input-border bg-input pr-1 focus-within:ring-2 focus-within:ring-ring">
                  <input
                    ref={replaceInput}
                    aria-label="Replace text"
                    placeholder={replaceShortcut ? `Replace (${replaceShortcut})` : 'Replace'}
                    spellCheck={false}
                    value={replacement}
                    onChange={(event) => setReplacement(event.target.value)}
                    className="h-full min-w-0 flex-1 bg-transparent px-2 text-input-foreground outline-none"
                  />
                  <OptionButton
                    label="Preserve Case"
                    pressed={preserveCase && !query.regex}
                    disabled={query.regex}
                    onClick={() => setPreserveCase(!preserveCase)}
                  >
                    <ALargeSmall className="size-4" aria-hidden />
                  </OptionButton>
                </div>
                <OptionButton
                  label="Replace All"
                  pressed={null}
                  disabled={!canReplace}
                  onClick={replaceAll}
                >
                  <ReplaceAll className="size-4" aria-hidden />
                </OptionButton>
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <input
            aria-label="File mask"
            placeholder="File mask: *.ts, !*.test.ts"
            spellCheck={false}
            value={query.fileMask}
            onChange={(event) => setQuery({ fileMask: event.target.value })}
            className="h-control min-w-0 flex-1 rounded-component border border-input-border bg-input px-2 text-input-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <OptionButton
            label="Include Non-Project Items"
            pressed={query.includeNonProject}
            onClick={() => setQuery({ includeNonProject: !query.includeNonProject })}
          >
            <PackageOpen className="size-4" aria-hidden />
          </OptionButton>
        </div>
        {query.scope.length > 0 ? (
          <div className="type-hint flex min-w-0 items-center gap-1">
            <span className="min-w-0 flex-1 truncate">
              In {query.scope.map((path) => fileName(path)).join(', ')}
            </span>
            <OptionButton
              label="Search the Whole Workspace"
              pressed={false}
              onClick={() => setQuery({ scope: [] })}
            >
              <X className="size-3.5" aria-hidden />
            </OptionButton>
          </div>
        ) : null}
        {summary ? (
          <p role="status" className="type-hint truncate">
            {summary}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="type-hint text-error">
            {error}
          </p>
        ) : null}
        {replaceReport ? <ReplaceSummary report={replaceReport} /> : null}
      </div>
      {count > 0 ? (
        <div
          ref={list}
          role="listbox"
          aria-label="Results"
          tabIndex={0}
          aria-activedescendant={matches.length > 0 ? optionId(active) : undefined}
          onKeyDown={onListKeyDown}
          className="group/results flex min-h-0 flex-col overflow-y-auto px-2 pb-2 outline-none"
        >
          {files.map((file: SearchFileResult, fileIndex) => (
            <div key={file.path} role="group" aria-label={fileName(file.path)}>
              <FileResultMenu
                path={file.path}
                onOpen={() => {
                  const first = file.matches[0]
                  // A folded file has no shown match to select: open its own first match directly.
                  if (collapsed.has(file.path) && first)
                    openFile(file.path, {
                      line: first.line,
                      start: first.start,
                      end: first.end,
                      focus: true
                    })
                  else open(firstIndex[fileIndex] ?? 0, true)
                }}
              >
                <div className="type-tree-row flex h-tree-row items-center gap-1.5 px-1.5">
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${collapsed.has(file.path) ? 'Expand' : 'Collapse'} ${fileName(file.path)}`}
                    aria-expanded={!collapsed.has(file.path)}
                    onClick={() => toggleFile(file.path)}
                    className="-ml-1 flex size-4 shrink-0 items-center justify-center rounded-button text-muted-foreground hover:text-foreground"
                  >
                    <ChevronRight
                      className={cn('size-4', !collapsed.has(file.path) && 'rotate-90')}
                      aria-hidden
                    />
                  </button>
                  <FileTreeIcon
                    kind="file"
                    name={fileName(file.path)}
                    className="size-4 shrink-0"
                  />
                  <span className="shrink-0">{fileName(file.path)}</span>
                  <span className="type-hint min-w-0 flex-1 truncate">
                    {folderLabel(file.path, namedFolders)}
                  </span>
                  <span className="type-hint shrink-0">{file.matches.length}</span>
                  {replaceShown ? (
                    <OptionButton
                      label={`Replace All in ${fileName(file.path)}`}
                      pressed={null}
                      disabled={!canReplace}
                      onClick={() => replaceIn([file])}
                    >
                      <ReplaceAll className="size-3.5" aria-hidden />
                    </OptionButton>
                  ) : null}
                </div>
              </FileResultMenu>
              {shownMatches(file).map((match, matchIndex) => {
                const at = (firstIndex[fileIndex] ?? 0) + matchIndex
                const selected = at === active
                return (
                  <FileResultMenu
                    key={`${match.line}:${match.start}`}
                    path={file.path}
                    onOpen={() => open(at, true)}
                  >
                    <div
                      id={optionId(at)}
                      role="option"
                      aria-selected={selected}
                      aria-label={`${fileName(file.path)} line ${match.line}: ${match.text.trim()}`}
                      onClick={() => open(at, false)}
                      onDoubleClick={() => open(at, true)}
                      className={cn(
                        'type-tree-row flex h-tree-row cursor-default items-center gap-2 rounded-component pr-1.5 pl-7 select-none',
                        selected
                          ? 'bg-selection-inactive group-focus-within/results:bg-selection group-focus-within/results:text-selection-foreground'
                          : 'hover:bg-row-hover'
                      )}
                    >
                      <MatchText match={match} />
                      <span className="type-hint shrink-0">{match.line}</span>
                      {replaceShown ? (
                        <OptionButton
                          label={`Replace ${fileName(file.path)} line ${match.line}`}
                          pressed={null}
                          disabled={!canReplace}
                          onClick={() => replaceIn([{ path: file.path, matches: [match] }])}
                        >
                          <Replace className="size-3.5" aria-hidden />
                        </OptionButton>
                      ) : null}
                    </div>
                  </FileResultMenu>
                )
              })}
            </div>
          ))}
        </div>
      ) : null}
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(shown) => {
          if (!shown) setConfirming(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            Replace {plural(confirmCount, 'match', 'matches')} in{' '}
            {plural(confirmFiles.length, 'file', 'files')}?
          </AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {replacement === ''
              ? 'Each match is deleted.'
              : `Each match is replaced with “${replacement}”.`}{' '}
            Open tabs with unsaved changes are edited, not saved.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogAction
              primary
              onClick={() => {
                if (confirming) void replace(confirming.files, confirming.query)
              }}
            >
              Replace All
            </AlertDialogAction>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
