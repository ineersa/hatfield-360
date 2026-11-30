import { ArchiveRestore, CircleAlert, Eye, Trash2 } from 'lucide-react'
import { type KeyboardEvent, useEffect, useId, useMemo, useRef } from 'react'
import { isDeleteKey } from '@/components/files/delete-key'
import { FileTreeIcon } from '@/components/icons/FileTreeIcon'
import { RootFolderIcon } from '@/components/icons/RootFolderIcon'
import { treeIndent, treeRowClass } from '@/components/tree/tree-row-style'
import { useAfterMenu } from '@/components/tree/use-after-menu'
import { useLoadingShown } from '@/components/tree/use-loading-delay'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/ui/action-button-classes'
import { ButtonLabel } from '@/components/ui/ButtonLabel'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { useSourceControlStore } from '@/state/source-control-store'
import { useStashStore } from '@/state/stash-store'
import type { ChangedFile, SourceControlGroup } from '../../../../shared/source-control-api'
import type { StashEntry } from '../../../../shared/stash-api'
import type { GitGroup } from './change-tree-rows'
import { CHANGE_KINDS, folderOf, nameOf } from './ChangesTree'

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** "main · 5m ago": where a stash was made and when. */
const stashHint = (stash: StashEntry, now: number): string =>
  [stash.detached ? 'detached HEAD' : stash.branch, agoText(stash.createdAt, now)]
    .filter((part) => part !== null)
    .join(' · ')

const optionKey = (root: string, id: string): string => `${root}\0${id}`

/** A stash row's right-click menu: the footer's actions. */
function StashMenu({ group, stash }: { group: GitGroup; stash: StashEntry }): React.JSX.Element {
  const busy = useSourceControlStore((state) => state.running !== null)
  const view = useStashStore((state) => state.view)
  const unstash = useStashStore((state) => state.unstash)
  const openDrop = useStashStore((state) => state.openDrop)
  const afterMenu = useAfterMenu()
  return (
    <ContextMenuContent onCloseAutoFocus={afterMenu.onCloseAutoFocus}>
      <ContextMenuItem onSelect={() => afterMenu.choose(() => view(group, stash))}>
        <Eye aria-hidden />
        View in hunk
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem disabled={busy} onSelect={() => void unstash(group, stash, false)}>
        <ArchiveRestore aria-hidden />
        Apply
      </ContextMenuItem>
      <ContextMenuItem disabled={busy} onSelect={() => void unstash(group, stash, true)}>
        <ArchiveRestore aria-hidden />
        Pop
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={busy}
        onSelect={() => afterMenu.choose(() => openDrop(group, stash))}
      >
        <Trash2 aria-hidden />
        Drop…
      </ContextMenuItem>
    </ContextMenuContent>
  )
}

/** A line in the list where a working tree's stashes would be: reading, none, or why not. */
function StashNote({
  children,
  error = false
}: {
  children: React.ReactNode
  error?: boolean
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'type-hint flex h-tree-row shrink-0 items-center gap-1.5 select-none',
        error && 'text-foreground'
      )}
      style={{ paddingLeft: treeIndent(1, 6) }}
    >
      {error ? <CircleAlert className="size-4 shrink-0 text-error" aria-hidden /> : null}
      <span className="truncate">{children}</span>
    </div>
  )
}

function Loading(): React.JSX.Element {
  const shown = useLoadingShown(true)
  return <StashNote>{shown ? 'Loading…' : ''}</StashNote>
}

/** The chosen stash's files, as the Commit tab lists changes: name, folder and change letter. */
function StashFileRow({ file }: { file: ChangedFile }): React.JSX.Element {
  const kind = CHANGE_KINDS[file.kind]
  const folder = folderOf(file.path)
  return (
    <li
      className="type-tree-row flex h-tree-row shrink-0 items-center gap-1 rounded-component pr-2.5 pl-2"
      title={
        file.originalPath === null ? file.path : `${file.path}, renamed from ${file.originalPath}`
      }
    >
      <FileTreeIcon kind="file" name={nameOf(file.path)} className="size-4 shrink-0" />
      <span className={cn('ml-1 min-w-0 truncate', kind.text)}>{nameOf(file.path)}</span>
      {folder ? (
        <span className="type-hint ml-1.5 min-w-0 shrink-[1000] truncate">{folder}</span>
      ) : null}
      <span className="sr-only">{kind.label}</span>
      <span
        aria-hidden
        className={cn('ml-auto w-4 shrink-0 pl-1 text-center font-mono', kind.text)}
      >
        {kind.letter}
      </span>
    </li>
  )
}

/** A small icon button on the files pane's header, named by its tooltip. */
function PaneButton({
  label,
  disabled = false,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-disabled={disabled || undefined}
          onClick={disabled ? undefined : onClick}
          className="flex size-small-icon-button shrink-0 items-center justify-center rounded-button text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {disabled ? 'Wait for the current action to finish' : label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The chosen stash's files, with View and Drop on their header. */
function StashFiles({ group, stash }: { group: GitGroup; stash: StashEntry }): React.JSX.Element {
  const files = useStashStore((state) => state.files)
  const view = useStashStore((state) => state.view)
  const openDrop = useStashStore((state) => state.openDrop)
  const busy = useSourceControlStore((state) => state.running !== null)
  const reading = files === null || files.id !== stash.id || files.files === null
  const shown = useLoadingShown(reading)
  return (
    <section
      aria-label="Stashed files"
      className="flex max-h-1/2 min-h-0 shrink-0 flex-col border-t border-border"
    >
      <div className="flex h-tree-row shrink-0 items-center gap-1.5 pr-2 pl-4 mt-1">
        <h3 className="type-hint flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate">{stash.message}</span>
          {files?.files && !reading ? (
            <span className="shrink-0 tabular-nums">{`· ${count(files.files.length, 'file')}`}</span>
          ) : null}
        </h3>
        <PaneButton label="View in hunk" onClick={() => view(group, stash)}>
          <Eye className="size-3.5" aria-hidden />
        </PaneButton>
        <PaneButton label="Drop stash…" disabled={busy} onClick={() => openDrop(group, stash)}>
          <Trash2 className="size-3.5" aria-hidden />
        </PaneButton>
      </div>
      {reading ? (
        <p className="type-hint px-4 pb-2" aria-live="polite">
          {shown ? 'Loading…' : null}
        </p>
      ) : files.problem !== null ? (
        <p role="alert" className="type-body px-4 pb-2 text-error">
          {`Couldn't read the stash's files: ${files.problem}`}
        </p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-px overflow-y-auto px-2 pb-2">
          {(files.files ?? []).map((file) => (
            <StashFileRow key={file.path} file={file} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** Apply and Pop for the chosen stash, where the Commit tab has Commit. */
function StashActions({ group, stash }: { group: GitGroup; stash: StashEntry }): React.JSX.Element {
  const running = useSourceControlStore((state) => state.running)
  const unstash = useStashStore((state) => state.unstash)
  const busy = running !== null
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-3">
      <button
        type="button"
        aria-disabled={busy || undefined}
        aria-busy={running === 'unstash' || undefined}
        className={PRIMARY_BUTTON}
        onClick={() => {
          if (!busy) void unstash(group, stash, false)
        }}
      >
        <ButtonLabel>Apply</ButtonLabel>
      </button>
      <button
        type="button"
        aria-disabled={busy || undefined}
        className={SECONDARY_BUTTON}
        onClick={() => {
          if (!busy) void unstash(group, stash, true)
        }}
      >
        <ButtonLabel>Pop</ButtonLabel>
      </button>
      {running === 'unstash' || running === 'drop-stash' ? (
        <Spinner className="size-4" aria-label="Working" />
      ) : null}
    </div>
  )
}

/**
 * The Git panel's Stash tab: each git working tree's stashes, newest first. A click chooses one and
 * lists its files below; Enter or a double click views it in hunk, the delete key asks to drop it.
 */
export function StashView({ groups }: { groups: SourceControlGroup[] | null }): React.JSX.Element {
  const stashes = useStashStore((state) => state.stashes)
  const chosen = useStashStore((state) => state.chosen)
  const load = useStashStore((state) => state.load)
  const choose = useStashStore((state) => state.choose)
  const elements = useRef(new Map<string, HTMLElement>())
  // A root can hold spaces, which would split an aria-labelledby reference.
  const idPrefix = useId()
  // Ages as of the last read: the list is a moment's look.
  const now = useStashStore((state) => state.readAt)

  const gitGroups = useMemo(
    () => (groups ?? []).filter((group): group is GitGroup => group.status === 'git'),
    [groups]
  )
  // Every status read (opening, focus, Refresh, after an action) reads the stashes again.
  useEffect(() => {
    void load(gitGroups)
  }, [gitGroups, load])

  const options = gitGroups.flatMap((group) =>
    (stashes[group.root]?.entries ?? []).map((stash) => ({ group, stash }))
  )
  const current = options.find(
    ({ group, stash }) => group.root === chosen?.root && stash.id === chosen.id
  )
  const tabbable = current ?? options[0]

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (current === undefined) return
    const { view, openDrop } = useStashStore.getState()
    const index = options.indexOf(current)
    const target = ((): (typeof options)[number] | undefined => {
      switch (event.key) {
        case 'ArrowDown':
          return options[Math.min(index + 1, options.length - 1)]
        case 'ArrowUp':
          return options[Math.max(index - 1, 0)]
        case 'Home':
          return options[0]
        case 'End':
          return options.at(-1)
        default:
          return undefined
      }
    })()
    if (target) {
      event.preventDefault()
      choose(target.group.root, target.stash.id)
      elements.current.get(optionKey(target.group.root, target.stash.id))?.focus()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      view(current.group, current.stash)
    } else if (isDeleteKey(event) && useSourceControlStore.getState().running === null) {
      event.preventDefault()
      openDrop(current.group, current.stash)
    }
  }

  if (gitGroups.length === 0)
    return (
      <p className="type-hint flex-1 px-4 pt-1">
        {groups === null ? null : 'No git repository in the workspace.'}
      </p>
    )

  return (
    <>
      <div
        role="listbox"
        aria-label="Stashes"
        className="group/tree flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2"
        onKeyDown={onKeyDown}
      >
        {gitGroups.map((group, groupIndex) => {
          const read = stashes[group.root]
          const labelId = `${idPrefix}-${groupIndex}`
          return (
            <div
              key={group.root}
              role="group"
              aria-labelledby={labelId}
              className="flex flex-col gap-px"
            >
              <div
                id={labelId}
                className="type-tree-row flex h-tree-row shrink-0 items-center gap-1 pr-2.5 select-none not-first:mt-1.5"
                style={{ paddingLeft: treeIndent(0, 6) }}
              >
                <RootFolderIcon className="size-4.5 shrink-0" />
                <span className="type-project-row ml-1 min-w-0 truncate">{group.name}</span>
                {read?.entries ? (
                  <span className="type-hint ml-1.5 shrink-0 tabular-nums">
                    {count(read.entries.length, 'stash')}
                  </span>
                ) : null}
              </div>
              {read === undefined || read.entries === null ? (
                <Loading />
              ) : read.problem !== null ? (
                <StashNote error>{`Couldn't read the stashes: ${read.problem}`}</StashNote>
              ) : read.entries.length === 0 ? (
                <StashNote>No stashes</StashNote>
              ) : (
                read.entries.map((stash) => {
                  const key = optionKey(group.root, stash.id)
                  const selected =
                    stash.id === current?.stash.id && group.root === current.group.root
                  const hint = stashHint(stash, now)
                  return (
                    <ContextMenu key={key}>
                      <ContextMenuTrigger asChild>
                        <div
                          ref={(element) => {
                            if (element) elements.current.set(key, element)
                            else elements.current.delete(key)
                          }}
                          role="option"
                          aria-selected={selected}
                          aria-description={hint}
                          tabIndex={
                            tabbable === undefined ||
                            tabbable.stash.id !== stash.id ||
                            tabbable.group.root !== group.root
                              ? -1
                              : 0
                          }
                          className={cn(
                            treeRowClass(selected),
                            'data-[state=open]:ring-1 data-[state=open]:ring-ring data-[state=open]:ring-inset'
                          )}
                          style={{ paddingLeft: treeIndent(1, 6) }}
                          onFocus={() => {
                            if (!selected) choose(group.root, stash.id)
                          }}
                          onClick={() => choose(group.root, stash.id)}
                          onContextMenu={() => choose(group.root, stash.id)}
                          onDoubleClick={() => useStashStore.getState().view(group, stash)}
                        >
                          <span className="min-w-0 truncate">{stash.message}</span>
                          <span
                            aria-hidden
                            className={cn(
                              'type-hint ml-1.5 min-w-0 shrink-[1000] truncate',
                              selected && 'group-focus-within/tree:text-selection-foreground'
                            )}
                          >
                            {hint}
                          </span>
                        </div>
                      </ContextMenuTrigger>
                      <StashMenu group={group} stash={stash} />
                    </ContextMenu>
                  )
                })
              )}
            </div>
          )
        })}
      </div>
      {current ? (
        <>
          <StashFiles group={current.group} stash={current.stash} />
          <StashActions group={current.group} stash={current.stash} />
        </>
      ) : null}
    </>
  )
}
