import { useEffect, useId, useRef, useState } from 'react'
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
import type { TaskProjectPreview } from '../../../../shared/task-board-api'
import { attentionRepositories } from './attention-repositories'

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
        className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (!closing.current) return
          closing.current = false
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription>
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

/**
 * The repository's name, typed, or picked from those Attention knows, which the typed text filters
 * as Attention's own search does. Enter picks a row only once the arrow keys are on it.
 */
function RepositoryField({
  value,
  onChange
}: {
  value: string
  onChange: (value: string) => void
}): React.JSX.Element {
  // Read once for the open dialog: what Attention holds, nothing asked of GitHub; none while it is off.
  const [names, setNames] = useState<string[]>([])
  const [active, setActive] = useState<number | null>(null)
  const [browsing, setBrowsing] = useState(true)
  const listId = useId()
  useEffect(() => {
    let current = true
    void window.desktop
      .readAttention()
      .then((view) => {
        if (current) setNames(attentionRepositories(view))
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [])
  const typed = value.trim().toLowerCase()
  const rows = browsing ? names.filter((name) => name.toLowerCase().includes(typed)) : []
  const current = active === null ? undefined : rows[active]
  const pick = (name: string): void => {
    setActive(null)
    setBrowsing(false)
    onChange(name)
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="type-body flex flex-col gap-1">
        Repository
        <Input
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current === undefined ? undefined : `${listId}-${active}`}
          aria-describedby="task-project-hint"
          value={value}
          placeholder="Search, or type owner/repo"
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setBrowsing(true)
              const down = event.key === 'ArrowDown'
              setActive(
                rows.length === 0
                  ? null
                  : down
                    ? Math.min(rows.length - 1, (active ?? -1) + 1)
                    : active === null || active === 0
                      ? null
                      : active - 1
              )
            } else if (event.key === 'Enter' && current !== undefined) {
              event.preventDefault()
              pick(current)
            }
          }}
          onChange={(event) => {
            setActive(null)
            setBrowsing(true)
            onChange(event.target.value)
          }}
        />
      </label>
      {rows.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Repositories"
          className="flex max-h-60 flex-col overflow-y-auto rounded-component border border-input-border p-1"
        >
          {rows.map((name, index) => (
            <li
              key={name}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={name === current}
              title={name}
              ref={
                name === current ? (row) => row?.scrollIntoView({ block: 'nearest' }) : undefined
              }
              // Focus stays in the field, where the keys are.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(name)}
              className={cn(
                'type-body flex h-list-row shrink-0 cursor-default items-center truncate rounded-component px-2 hover:bg-row-hover',
                name === current && 'bg-popover-selection text-popover-selection-foreground'
              )}
            >
              {name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function AddProjectForm({ onDone }: { onDone: () => void }): React.JSX.Element {
  const checkProject = useTaskBoardStore((state) => state.checkProject)
  const addProject = useTaskBoardStore((state) => state.addProject)
  const [repository, setRepository] = useState('')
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
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        if (preview === null) void check()
        else void add(preview)
      }}
    >
      <RepositoryField
        value={repository}
        onChange={(name) => {
          setRepository(name)
          setPreview(null)
          setMessage(null)
          setBusy(false)
          asked.current++
        }}
      />
      <p id="task-project-hint" className="type-hint">
        owner/repo, or host/owner/repo on a ghe.com tenant. The workflow field is found
        automatically.
      </p>
      {preview === null ? null : <PreviewText preview={preview} />}
      {message === null ? null : (
        <p role="alert" className="type-hint text-warning">
          {message}
        </p>
      )}
      <DialogFooter>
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
