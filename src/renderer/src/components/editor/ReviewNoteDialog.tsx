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
          {status.review === null
            ? 'No hunk tab reviews this file, and it isn’t in a git repository of the workspace.'
            : `No hunk review is running for ${status.review.name}. Notes go into hunk’s live review session: start Review, then add the note.`}
        </p>
      )
    case 'review-starting':
      return (
        <AlertDialogDescription>
          Review is starting in the Git view. Add the note once hunk shows the file.
        </AlertDialogDescription>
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
  const startReview = useReviewNoteStore((state) => state.startReview)
  const [text, setText] = useState('')
  const { from, to } = draft.lines
  const where = from === to ? `line ${to}` : `lines ${from}–${to}`
  const offerReview = draft.status.kind === 'no-session' && draft.status.review !== null
  const submit = (): void => void send(text)
  return (
    <AlertDialog open onOpenChange={(open) => !open && cancel()}>
      <AlertDialogContent>
        <AlertDialogTitle>{`Review Note on ${fileName(draft.path)}, ${where}`}</AlertDialogTitle>
        <Textarea
          aria-label="Review note"
          autoFocus
          rows={4}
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
          {offerReview ? (
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                startReview()
              }}
            >
              Start Review
            </AlertDialogAction>
          ) : null}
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
