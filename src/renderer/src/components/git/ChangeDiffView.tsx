import { X } from 'lucide-react'
import { ReadOnlyDiff } from '@/components/editor/ReadOnlyDiff'
import { FileTreeIcon } from '@/components/icons/FileTreeIcon'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useEffect, useRef } from 'react'
import { type ChangeDiffView as ChangeDiffState, useHunkTabStore } from '@/state/hunk-tab-store'
import { useSourceControlStore } from '@/state/source-control-store'
import type { ChangeDiff } from '../../../../shared/source-control-api'
import { CHANGE_KINDS, nameOf } from './ChangesTree'

/** What shows in the diff's place when there is no text to compare. */
function noDiffText(diff: Exclude<ChangeDiff, { status: 'text' }>): string {
  if (diff.status === 'binary') return 'A binary file: there is no text to compare.'
  if (diff.status === 'too-large')
    return `Too large to compare here (${(diff.size / 1024 / 1024).toFixed(1)} MB).`
  return diff.reason
}

/**
 * The Git view's own diff of one changed file, HEAD against the working tree: without hunk, for an
 * untracked file, or when hunk couldn't show the file. Loaded with the editor's code.
 */
export function ChangeDiffView({ view }: { view: ChangeDiffState }): React.JSX.Element {
  const missing = useHunkTabStore((state) => state.missing)
  const close = useHunkTabStore((state) => state.closeChangeDiff)
  const groups = useSourceControlStore((state) => state.groups)
  // A commit, rollback or edit since: the diff follows, or closes once nothing is left of it.
  const shownWith = useRef(groups)
  useEffect(() => {
    if (groups === null || groups === shownWith.current) return
    shownWith.current = groups
    useHunkTabStore.getState().followStatus(groups)
  }, [groups])
  const { file, diff, note } = view
  const kind = CHANGE_KINDS[file.kind]
  return (
    <section
      aria-label={`Changes in ${file.path}`}
      className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-island"
    >
      <div className="flex h-tab-bar shrink-0 items-center gap-2 bg-frame px-3 shadow-[inset_0_-1px_0_var(--separator)]">
        <FileTreeIcon kind="file" name={nameOf(file.path)} className="size-4 shrink-0" />
        <span className={cn('min-w-0 truncate', kind.text)}>{file.path}</span>
        <span className="type-hint shrink-0">
          {file.originalPath === null ? kind.label : `renamed from ${file.originalPath}`}
        </span>
        {missing || note !== null ? (
          <span className="type-hint ml-auto min-w-0 truncate" title={note ?? undefined}>
            {note ?? 'hunk isn’t installed: a plain diff.'}
          </span>
        ) : null}
        {missing ? (
          <Button variant="ghost" size="xs" onClick={close}>
            Install hunk…
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="xs"
          className={cn(!missing && note === null && 'ml-auto')}
          onClick={close}
        >
          <X aria-hidden />
          Close
        </Button>
      </div>
      {diff.status === 'loading' ? (
        <p className="type-hint p-4" aria-live="polite">
          Loading…
        </p>
      ) : diff.status === 'text' ? (
        <ReadOnlyDiff
          path={file.path}
          original={diff.original}
          modified={diff.modified}
          labels={{ original: 'HEAD', modified: 'Working tree' }}
          className="flex-1 px-3 pt-2"
        />
      ) : (
        <p className="type-description m-auto max-w-md p-8 text-center">{noDiffText(diff)}</p>
      )}
    </section>
  )
}
