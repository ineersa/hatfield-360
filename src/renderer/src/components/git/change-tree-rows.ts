import type { ChangedFile, SourceControlGroup } from '../../../../shared/source-control-api'
import type { FolderListing, OpenFolders } from './untracked-folders'

export type GitGroup = Extract<SourceControlGroup, { status: 'git' }>

/** A changed file's identity across refreshes: its working tree and path. */
export const fileKey = (root: string, path: string): string => `${root}\0${path}`

/** The Unversioned Files row of a group; no path holds `\0`, so no file shares it. */
const unversionedKey = (root: string): string => `${root}\0unversioned\0`

/** The notice of a group's operation in progress. */
const operationKey = (root: string): string => `${root}\0operation\0`

export const isUntracked = (file: ChangedFile): boolean => file.kind === 'untracked'

/** The changes that can be committed: an untracked file is added to version control first. */
export const trackedFiles = (group: GitGroup): ChangedFile[] =>
  group.files.filter((file) => !isUntracked(file))

export const untrackedFiles = (group: GitGroup): ChangedFile[] => group.files.filter(isUntracked)

/** A row of the Commit panel's changes tree; `indent` is 1 in a linked worktree's group, listed under its repository's. */
export type ChangeRow = (
  | { type: 'group'; key: string; group: SourceControlGroup; expanded: boolean }
  /**
   * `depth` 2 is under the group's Unversioned Files row, deeper in an unfolded untracked folder;
   * `expanded` says whether an untracked folder is unfolded.
   */
  | {
      type: 'file'
      key: string
      group: GitGroup
      file: ChangedFile
      depth: number
      expanded: boolean
    }
  /** Under an unfolded untracked folder: its listing loading or failed, nothing in it, or how many entries weren't listed. */
  | {
      type: 'listing'
      key: string
      depth: number
      note: 'loading' | 'empty' | { more: number } | { failed: string }
    }
  | { type: 'unversioned'; key: string; group: GitGroup; files: ChangedFile[]; expanded: boolean }
  /** The merge, cherry-pick, revert or rebase under way in the group, above its files. */
  | { type: 'operation'; key: string; group: GitGroup }
  /** Says why a group lists no files: none changed, not git, or git failed. */
  | { type: 'note'; key: string; note: 'clean' | 'not-git' }
  | { type: 'error'; key: string; message: string }
) & { indent: number }

type Unindented = ChangeRow extends infer Row
  ? Row extends unknown
    ? Omit<Row, 'indent'>
    : never
  : never

const fileRows = (group: GitGroup, files: ChangedFile[], depth: number): Unindented[] =>
  files.map((file) => ({
    type: 'file',
    key: fileKey(group.root, file.path),
    group,
    file,
    depth,
    expanded: false
  }))

/** Untracked entries, each unfolded folder followed by what its listing holds, one level deeper. */
function untrackedRows(
  group: GitGroup,
  files: ChangedFile[],
  depth: number,
  open: OpenFolders
): Unindented[] {
  return files.flatMap((file): Unindented[] => {
    const key = fileKey(group.root, file.path)
    const listing = file.folder ? open.get(key) : undefined
    const row: Unindented = { type: 'file', key, group, file, depth, expanded: !!listing }
    return listing ? [row, ...listingRows(group, key, listing, depth + 1, open)] : [row]
  })
}

function listingRows(
  group: GitGroup,
  key: string,
  listing: FolderListing,
  depth: number,
  open: OpenFolders
): Unindented[] {
  const note = (value: Extract<ChangeRow, { type: 'listing' }>['note']): Unindented => ({
    type: 'listing',
    key: `${key}\0listing`,
    depth,
    note: value
  })
  if (listing.status === 'loading') return [note('loading')]
  if (listing.status === 'failed') return [note({ failed: listing.message })]
  if (listing.entries.length === 0) return [note('empty')]
  return [
    ...untrackedRows(group, listing.entries, depth, open),
    ...(listing.more > 0 ? [note({ more: listing.more })] : [])
  ]
}

/** Conflicted files first, the rest in git's order: during an operation they are what blocks the commit. */
const conflictsFirst = (files: ChangedFile[]): ChangedFile[] => [
  ...files.filter((file) => file.kind === 'conflicted'),
  ...files.filter((file) => file.kind !== 'conflicted')
]

/**
 * Each group's row, followed (unless folded) by the notice of an operation in progress, its
 * tracked changes (conflicted first during an operation) and then its Unversioned Files row,
 * folded unless its root is in `unversionedOpen`, or a row saying why it has none. An untracked
 * folder in `open` is followed by its entries. A linked worktree's group comes after its
 * repository's, one level in, and folds away with it.
 */
export function changeTreeRows(
  groups: readonly SourceControlGroup[],
  collapsed: ReadonlySet<string>,
  unversionedOpen: ReadonlySet<string>,
  open: OpenFolders
): ChangeRow[] {
  const roots = new Set(groups.map((group) => group.root))
  const nested = (group: SourceControlGroup): boolean =>
    group.parent !== null && group.parent !== group.root && roots.has(group.parent)
  return groups
    .filter((group) => !nested(group))
    .flatMap((group) => {
      const own = groupRows(group, collapsed, unversionedOpen, open).map((row) => ({
        ...row,
        indent: 0
      }))
      if (collapsed.has(group.root)) return own
      const children = groups
        .filter((child) => nested(child) && child.parent === group.root)
        .flatMap((child) =>
          groupRows(child, collapsed, unversionedOpen, open).map((row) => ({ ...row, indent: 1 }))
        )
      return [...own, ...children]
    })
}

function groupRows(
  group: SourceControlGroup,
  collapsed: ReadonlySet<string>,
  unversionedOpen: ReadonlySet<string>,
  open: OpenFolders
): Unindented[] {
  const expanded = !collapsed.has(group.root)
  const head: Unindented = { type: 'group', key: group.root, group, expanded }
  if (!expanded) return [head]
  const inner = `${group.root}\0`
  if (group.status === 'not-git') return [head, { type: 'note', key: inner, note: 'not-git' }]
  if (group.status === 'error') return [head, { type: 'error', key: inner, message: group.message }]
  const notice: Unindented[] =
    group.operation === null ? [] : [{ type: 'operation', key: operationKey(group.root), group }]
  if (group.files.length === 0)
    return [head, ...notice, { type: 'note', key: inner, note: 'clean' }]
  const untracked = untrackedFiles(group)
  const unfolded = unversionedOpen.has(group.root)
  const unversioned: Unindented[] =
    untracked.length === 0
      ? []
      : [
          {
            type: 'unversioned',
            key: unversionedKey(group.root),
            group,
            files: untracked,
            expanded: unfolded
          },
          ...(unfolded ? untrackedRows(group, untracked, 2, open) : [])
        ]
  const tracked =
    group.operation === null ? trackedFiles(group) : conflictsFirst(trackedFiles(group))
  return [head, ...notice, ...fileRows(group, tracked, 1), ...unversioned]
}

export type CheckState = 'checked' | 'unchecked' | 'mixed'

/** How many of `files` (of the working tree at `root`) are in `checked`: none, some or all. */
export function filesCheckState(
  root: string,
  files: readonly ChangedFile[],
  checked: ReadonlySet<string>
): CheckState {
  const count = files.filter((file) => checked.has(fileKey(root, file.path))).length
  if (count === 0) return 'unchecked'
  return count === files.length ? 'checked' : 'mixed'
}

/** Adds every one of `files` to `checked`, or takes them all out when every one already is in. */
export function toggleFilesChecks(
  root: string,
  files: readonly ChangedFile[],
  checked: ReadonlySet<string>
): Set<string> {
  const keys = files.map((file) => fileKey(root, file.path))
  const next = new Set(checked)
  if (filesCheckState(root, files, checked) === 'checked') for (const key of keys) next.delete(key)
  else for (const key of keys) next.add(key)
  return next
}

/**
 * The keys of `checked` whose files are still listed among `filesOf` each git group; files that
 * went away (committed, reverted) or changed side (added to version control) lose theirs.
 */
export function keepListedChecks(
  checked: ReadonlySet<string>,
  groups: readonly SourceControlGroup[],
  filesOf: (group: GitGroup) => ChangedFile[]
): ReadonlySet<string> {
  const listed = new Set(
    groups.flatMap((group) =>
      group.status === 'git' ? filesOf(group).map((file) => fileKey(group.root, file.path)) : []
    )
  )
  const kept = [...checked].filter((key) => listed.has(key))
  return kept.length === checked.size ? checked : new Set(kept)
}

/** The git groups with files of `filesOf` in `checked`, in workspace order, each with those files. */
export function checkedFilesByGroup(
  groups: readonly SourceControlGroup[],
  checked: ReadonlySet<string>,
  filesOf: (group: GitGroup) => ChangedFile[]
): { group: GitGroup; files: ChangedFile[] }[] {
  return groups.flatMap((group) => {
    if (group.status !== 'git') return []
    const files = filesOf(group).filter((file) => checked.has(fileKey(group.root, file.path)))
    return files.length > 0 ? [{ group, files }] : []
  })
}
