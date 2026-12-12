import { useSyncExternalStore } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { useEditorTabStore } from '@/state/editor-tab-store'
import {
  cancelConflict,
  conflictVersions,
  conflictVersionsChanged,
  keepEdits,
  loadDiskVersion,
  subscribeConflictVersions
} from './editor-documents'
import { fileName } from './editor-tab-labels'
import { ReadOnlyDiff } from './ReadOnlyDiff'

/** The file on disk against the tab's text, read again whenever the file changes during the question. */
function ConflictPreview({ path }: { path: string }): React.JSX.Element | null {
  // Renders again when the file on disk changes; the diff is made again only if a text differs.
  useSyncExternalStore(subscribeConflictVersions, conflictVersionsChanged)
  const versions = conflictVersions(path)
  if (versions === null) return null
  if (versions.disk.status === 'none')
    return <p className="type-description">{versions.disk.reason}</p>
  return (
    <ReadOnlyDiff
      path={path}
      original={versions.disk.text}
      modified={versions.yours}
      labels={{ original: 'Disk version', modified: 'Your version' }}
      className="h-diff-preview"
    />
  )
}

/**
 * Asks which version stays when a tab with unsaved edits finds its file changed on disk: seen
 * there, or found by a save, which then wrote nothing. The active tab is asked about first, and only
 * while the Files view shows (`hidden` otherwise); the question waits until then. It shows what
 * differs between the two.
 */
export function ExternalChangeDialog({ hidden }: { hidden: boolean }): React.JSX.Element {
  const tabs = useEditorTabStore((state) => state.tabs)
  const activePath = useEditorTabStore((state) => state.activePath)
  const conflicted = tabs.filter((tab) => tab.conflict !== null)
  const tab = conflicted.find((each) => each.path === activePath) ?? conflicted[0]
  const name = tab ? fileName(tab.path) : ''
  const onSave = tab?.conflict === 'save'

  return (
    <AlertDialog
      open={tab !== undefined && !hidden}
      onOpenChange={(open) => {
        // Escape cancels a save; a change seen on disk needs an answer.
        if (!open && tab && onSave) cancelConflict(tab.path)
      }}
    >
      <AlertDialogContent
        className="sm:max-w-4xl"
        onEscapeKeyDown={(event) => {
          if (!onSave) event.preventDefault()
        }}
      >
        <AlertDialogTitle>{name} changed on disk</AlertDialogTitle>
        <AlertDialogDescription>
          {onSave
            ? `It changed since it was opened, so it wasn't saved. Overwrite it with your version, or load the version on disk and lose your changes?`
            : `Keep your unsaved changes (saving will overwrite the file), or load the version on disk and lose them?`}
        </AlertDialogDescription>
        {tab ? <ConflictPreview path={tab.path} /> : null}
        <AlertDialogFooter>
          <AlertDialogAction
            className="mr-auto"
            onClick={() => {
              if (tab) loadDiskVersion(tab.path)
            }}
          >
            Load Disk Version
          </AlertDialogAction>
          {onSave ? <AlertDialogCancel>Cancel</AlertDialogCancel> : null}
          <AlertDialogAction
            primary
            autoFocus
            onClick={() => {
              if (tab) keepEdits(tab.path)
            }}
          >
            {onSave ? 'Overwrite' : 'Keep My Version'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
