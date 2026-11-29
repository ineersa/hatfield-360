import { useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Textarea } from '@/components/ui/textarea'
import { type ReviewNoteDraft, useReviewNoteStore } from '@/state/review-note-store'

const fileName = (path: string): string => path.split(/[/\\]/).at(-1) ?? path

/** What the dialog says under the note: where it goes, or why it hasn't gone. */
function Status({ draft }: { draft: ReviewNoteDraft }): React.JSX.Element {
  const { status } = draft
  switch (status.kind) {
    case 'no-session':
      return (
        <p role="alert" className="type-body text-error">
          No open hunk tab has this file in its diff. Notes go into a hunk review: open one that
          shows the file in the Git view (Review for uncommitted changes, Branch for the
          branch&rsquo;s commits), then add the note.
        </p>
      )
    case 'failed':
      return (
        <p role="alert" className="type-body text-error">
          {`hunk didn’t take the note: ${status.reason}`}
        </p>
      )
    default:
      return (
        <AlertDialogDescription>
          The note goes into the hunk review session of the shown hunk tab, or the first that
          reviews this file, where you and agents can answer it.
        </AlertDialogDescription>
      )
  }
}

function NoteForm({ draft }: { draft: ReviewNoteDraft }): React.JSX.Element {
  const cancel = useReviewNoteStore((state) => state.cancel)
  const send = useReviewNoteStore((state) => state.send)
  const [text, setText] = useState('')
  const { from, to } = draft.lines
  const where = from === to ? `line ${to}` : `lines ${from}–${to}`
  const submit = (): void => void send(text)
  return (
    <AlertDialog open onOpenChange={(open) => !open && cancel()}>
      {/* Resized from its corner, the note field taking the room. */}
      <AlertDialogContent className="max-h-[90vh] w-md min-w-80 resize grid-rows-[auto_1fr_auto_auto] overflow-auto sm:max-w-[90vw]">
        <AlertDialogTitle>{`Review Note on ${fileName(draft.path)}, ${where}`}</AlertDialogTitle>
        <Textarea
          aria-label="Review note"
          autoFocus
          rows={4}
          className="field-sizing-fixed resize-none"
          placeholder="What should change, or what do you want to ask? Start with ? to ask an agent."
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
            event.preventDefault()
            submit()
          }}
        />
        <Status draft={draft} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            primary
            disabled={text.trim() === '' || draft.status.kind === 'sending'}
            onClick={(event) => {
              // The dialog closes once hunk has the note.
              event.preventDefault()
              submit()
            }}
          >
            Add Note
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Add Review Note's dialog, while one is open. */
export function ReviewNoteDialog(): React.JSX.Element | null {
  const draft = useReviewNoteStore((state) => state.draft)
  // A new draft starts with an empty note.
  return draft === null ? null : <NoteForm key={draft.id} draft={draft} />
}
