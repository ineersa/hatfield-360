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
import { Input } from '@/components/ui/input'
import { useSourceControlStore } from '@/state/source-control-store'
import { type StashDialog, useStashStore } from '@/state/stash-store'
import { MAX_STASH_MESSAGE_LENGTH } from '../../../../shared/stash-api'
import { ChangedFileList } from './ChangedFileList'

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Names the files a stash takes and asks for its message; nothing is stashed until Stash. */
function StashChangesDialog({
  dialog
}: {
  dialog: Extract<StashDialog, { kind: 'stash' }>
}): React.JSX.Element {
  const stash = useStashStore((state) => state.stash)
  const close = useStashStore((state) => state.close)
  const busy = useSourceControlStore((state) => state.running !== null)
  const [message, setMessage] = useState('')
  const { group, files, untracked } = dialog.target
  const submit = (): void => {
    if (!busy) void stash(message)
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogTitle>Stash Changes</AlertDialogTitle>
        <ChangedFileList
          label="Files to stash"
          targets={[{ group, files: [...files, ...untracked] }]}
        />
        <AlertDialogDescription>
          {`Puts ${count(files.length + untracked.length, 'file')} of ${group.name} aside and returns ${files.length + untracked.length === 1 ? 'it' : 'them'} to the last commit${untracked.length > 0 ? ' (a new file leaves the disk)' : ''}. Other changes stay. The Stash tab brings ${files.length + untracked.length === 1 ? 'it' : 'them'} back.`}
        </AlertDialogDescription>
        <Input
          aria-label="Stash message"
          autoFocus
          placeholder="Message (optional)"
          maxLength={MAX_STASH_MESSAGE_LENGTH}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            submit()
          }}
        />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction primary disabled={busy} onClick={submit}>
            Stash
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Confirms dropping a stash: git keeps no easy way back. */
function DropStashDialog({
  dialog
}: {
  dialog: Extract<StashDialog, { kind: 'drop' }>
}): React.JSX.Element {
  const close = useStashStore((state) => state.close)
  const drop = useStashStore((state) => state.drop)
  const busy = useSourceControlStore((state) => state.running !== null)
  return (
    <AlertDialog open onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogTitle>{`Drop “${dialog.stash.message}”?`}</AlertDialogTitle>
        <AlertDialogDescription>
          {`The stash leaves ${dialog.group.name} with its changes. This can't be undone from here.`}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
          <AlertDialogAction primary disabled={busy} onClick={() => void drop()}>
            Drop
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The Stash or Drop dialog the Git panel asked for. */
export function StashDialogs(): React.JSX.Element | null {
  const dialog = useStashStore((state) => state.dialog)
  if (dialog === null) return null
  return dialog.kind === 'stash' ? (
    <StashChangesDialog key={dialog.target.group.root} dialog={dialog} />
  ) : (
    <DropStashDialog key={dialog.stash.id} dialog={dialog} />
  )
}
