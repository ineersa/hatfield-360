import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { useTaskBoardStore } from '@/state/task-board-store'
import type {
  TaskProjectPreview,
  TaskRepositorySuggestions
} from '../../../../shared/task-board-api'
import { matchingSuggestions, type Suggestion, suggestionGaps } from './repository-suggestions'

/** What adding the checked repository will show, in the user's words. */
function PreviewText({ preview }: { preview: TaskProjectPreview }): React.JSX.Element {
  const where =
    preview.fieldFrom === 'workspace'
      ? 'as the workspace project settings name it'
      : 'the one issue field that holds the workflow’s stages'
  return (
    <div className="flex flex-col gap-1" role="status">
      <p className="type-body">
        {preview.host === 'github.com' ? preview.name : `${preview.host}/${preview.name}`}: tasks by
        its “{preview.field}” field, {where}, read as {preview.account}.
      </p>
      <p className="type-hint">
        Its active tasks show under All projects, for {preview.account} only.
        {preview.workspace.length > 0
          ? ` ${preview.workspace.join(', ')} already name it: while open, their settings apply and it stays one row.`
          : ' It has no local checkout here, so no terminal starts from it.'}
      </p>
    </div>
  )
}

/**
 * Adds a repository to Tasks on this machine: its workflow field is found read-only, never asked
 * for, and nothing changes on GitHub or in any project's settings.
 */
export function AddTaskProjectDialog({
  open,
  onOpenChange,
  returnFocus
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Focuses what opened it as the user closes it: it has no trigger of its own to go back to. */
  returnFocus: () => void
}): React.JSX.Element {
  // Closed by the user (Escape, Cancel, the close button or an add), not by the board it was
  // opened beside going away: only then does focus go back.
  const closing = useRef(false)
  const close = (): void => {
    closing.current = true
    onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        className="max-h-[calc(100vh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (!closing.current) return
          closing.current = false
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          {/* A short window's room goes to the list; it is still read out. */}
          <DialogDescription className="[@media(max-height:30rem)]:sr-only">
            A project shows its repository’s workflow tasks in Tasks, on this machine only. GitHub
            tracking, alerts and every project’s settings stay as they are.
          </DialogDescription>
        </DialogHeader>
        {/* Its name, check and preview go with the dialog: none is kept for the next opening. */}
        {open ? <AddProjectForm onDone={close} /> : null}
      </DialogContent>
    </Dialog>
  )
}

/** The most rows drawn: typing narrows the rest. */
const ROWS = 100

/** How much of the list the typed text leaves, in words: never as a count of all there are. */
function coverage(matches: number, value: string): string {
  if (matches > ROWS) return `First ${ROWS} of ${matches} listed: type to narrow them.`
  if (matches > 0) return `${matches} ${matches === 1 ? 'repository' : 'repositories'} listed.`
  return value.trim() === ''
    ? 'GitHub lists no repository with issues for this account.'
    : 'No listed repository matches. Check repository looks it up as typed.'
}

/**
 * The repository's name, typed or picked from those the signed-in accounts read on GitHub, listed
 * below while `browsing`. Enter picks a row only once the arrow keys are on it: it otherwise goes to
 * the form, with the name as typed.
 */
function RepositoryField({
  value,
  browsing,
  onChange,
  onBrowse
}: {
  value: string
  browsing: boolean
  onChange: (value: string, picked: boolean) => void
  onBrowse: () => void
}): React.JSX.Element {
  const suggestRepositories = useTaskBoardStore((state) => state.suggestRepositories)
  const board = useTaskBoardStore((state) => state.repositories)
  // Held by the open dialog alone, and asked for once: typing filters it here.
  const [suggestions, setSuggestions] = useState<TaskRepositorySuggestions | null>(null)
  const [active, setActive] = useState<number | null>(null)
  const listId = useId()
  const hintId = useId()
  // One request for each opening, also where React runs the effect twice.
  const request = useRef<Promise<TaskRepositorySuggestions> | null>(null)
  useEffect(() => {
    let current = true
    const asked = request.current ?? suggestRepositories()
    request.current = asked
    void asked.then((answer) => {
      if (current) setSuggestions(answer)
    })
    return () => {
      current = false
    }
  }, [suggestRepositories])
  const matches = useMemo(
    () =>
      suggestions?.status === 'listed'
        ? matchingSuggestions(suggestions.accounts, board, value)
        : [],
    [suggestions, board, value]
  )
  const rows = matches.slice(0, ROWS)
  const open = browsing && rows.length > 0
  const current = open && active !== null ? rows[active] : undefined
  const pick = ({ id, added }: Suggestion): void => {
    if (added) return
    setActive(null)
    onChange(id, true)
  }
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!browsing) onBrowse()
      else if (rows.length > 0)
        setActive(
          event.key === 'ArrowDown'
            ? Math.min(rows.length - 1, (active ?? -1) + 1)
            : active === null || active === 0
              ? null
              : active - 1
        )
    } else if (event.key === 'Enter' && current !== undefined) {
      event.preventDefault()
      pick(current)
    }
  }
  const gaps = suggestions === null ? null : suggestionGaps(suggestions)
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-1">
      <label className="type-body flex flex-col gap-1">
        Repository
        <Input
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current === undefined ? undefined : `${listId}-${active}`}
          aria-describedby={hintId}
          value={value}
          placeholder="Search, or type owner/repo"
          autoComplete="off"
          spellCheck={false}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setActive(null)
            onChange(event.target.value, false)
          }}
        />
      </label>
      {browsing ? (
        <>
          {open ? (
            <ul
              id={listId}
              role="listbox"
              aria-label="Repositories"
              className="flex max-h-60 min-h-list-row flex-col overflow-y-auto rounded-component border border-input-border p-1"
            >
              {rows.map((each, index) => (
                <li
                  key={each.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={each === current}
                  aria-disabled={each.added || undefined}
                  title={each.id}
                  ref={
                    each === current
                      ? (row) => row?.scrollIntoView({ block: 'nearest' })
                      : undefined
                  }
                  // Focus stays in the field, where the keys are.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(each)}
                  className={cn(
                    'type-body flex h-list-row shrink-0 cursor-default items-center gap-2 rounded-component px-2',
                    each.added ? 'text-muted-foreground' : 'hover:bg-row-hover',
                    each === current && 'bg-popover-selection text-popover-selection-foreground'
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{each.id}</span>
                  {each.added ? <span className="shrink-0">Added</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <p role="status" className="type-hint">
            {suggestions === null ? (
              <span className="flex items-center gap-2">
                <Spinner className="size-3.5" aria-hidden />
                Listing your repositories…
              </span>
            ) : (
              [
                // With nothing listed, what is left out says why: the account may have some.
                ...(suggestions.status === 'listed' &&
                (gaps === null || matches.length > 0 || value.trim() !== '')
                  ? [coverage(matches.length, value)]
                  : []),
                ...(gaps === null ? [] : [gaps])
              ].join(' ')
            )}
          </p>
        </>
      ) : null}
      <p id={hintId} className={cn('type-hint', open && 'sr-only')}>
        owner/repo, or host/owner/repo on a ghe.com tenant. The workflow field is found
        automatically.
      </p>
    </div>
  )
}

function AddProjectForm({ onDone }: { onDone: () => void }): React.JSX.Element {
  const checkProject = useTaskBoardStore((state) => state.checkProject)
  const addProject = useTaskBoardStore((state) => state.addProject)
  const [repository, setRepository] = useState('')
  // The list gives way to the name picked or checked, until the name changes again.
  const [browsing, setBrowsing] = useState(true)
  const [preview, setPreview] = useState<TaskProjectPreview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Each check or add answers only while the name it was asked for is still the one typed.
  const asked = useRef(0)
  // An answer arriving once the form is gone changes nothing.
  useEffect(
    () => () => {
      asked.current++
    },
    []
  )
  const check = async (): Promise<void> => {
    const request = ++asked.current
    setBusy(true)
    setBrowsing(false)
    setMessage(null)
    const result = await checkProject(repository)
    if (asked.current !== request) return
    setBusy(false)
    if (result.status === 'ready') setPreview(result.preview)
    else setMessage(result.message)
  }
  const add = async (shown: TaskProjectPreview): Promise<void> => {
    const request = ++asked.current
    setBusy(true)
    const result = await addProject({
      repository: shown.host === 'github.com' ? shown.name : `${shown.host}/${shown.name}`,
      field: shown.field,
      account: shown.account
    })
    if (asked.current !== request) return
    if (result.status === 'done') {
      onDone()
      return
    }
    setBusy(false)
    setPreview(null)
    setMessage(result.message)
  }
  return (
    <form
      className="flex min-h-0 min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        if (preview === null) void check()
        else void add(preview)
      }}
    >
      <RepositoryField
        value={repository}
        browsing={browsing}
        onBrowse={() => setBrowsing(true)}
        onChange={(name, picked) => {
          setRepository(name)
          setBrowsing(!picked)
          setPreview(null)
          setMessage(null)
          setBusy(false)
          asked.current++
        }}
      />
      {preview === null ? null : <PreviewText preview={preview} />}
      {message === null ? null : (
        <p role="alert" className="type-hint text-warning">
          {message}
        </p>
      )}
      <DialogFooter className="flex-row justify-end">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || repository.trim() === ''}>
          {busy ? <Spinner /> : null}
          {preview === null ? 'Check repository' : 'Add project'}
        </Button>
      </DialogFooter>
    </form>
  )
}
