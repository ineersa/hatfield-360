import { useEffect, useRef, useState } from 'react'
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
import { useTaskBoardStore } from '@/state/task-board-store'
import type { TaskProjectPreview } from '../../../../shared/task-board-api'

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
        className="sm:max-w-lg"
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
      <label className="type-body flex flex-col gap-1">
        Repository
        <Input
          value={repository}
          placeholder="owner/repo"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="task-project-hint"
          onChange={(event) => {
            setRepository(event.target.value)
            setPreview(null)
            setMessage(null)
            setBusy(false)
            asked.current++
          }}
        />
      </label>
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
