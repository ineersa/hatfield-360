import { foldersAbove } from '../../../../shared/repository-paths'
import type { ChangedFile } from '../../../../shared/source-control-api'
import { type CheckState, fileKey, type GitGroup, untrackedFiles } from './change-tree-rows'

/** What the panel holds of an unfolded untracked folder: main's listing once it arrives. */
export type FolderListing =
  | { status: 'loading' }
  | { status: 'loaded'; entries: ChangedFile[]; more: number }
  | { status: 'failed'; message: string }

/** The unfolded untracked folders by `fileKey`, each with its listing; a folded one isn't in it. */
export type OpenFolders = ReadonlyMap<string, FolderListing>

/** What starts every key of an entry inside the folder at `key`. */
const inside = (key: string): string => `${key}/`

/** The keys of `keys` that are the folder at `key` or anything in it. */
const withinFolder = (keys: Iterable<string>, key: string): string[] =>
  [...keys].filter((each) => each === key || each.startsWith(inside(key)))

/** Every untracked entry the panel lists for the group, nested repositories included. */
function listedUntracked(group: GitGroup, open: OpenFolders): ChangedFile[] {
  const prefix = fileKey(group.root, '')
  const listed = [...open].flatMap(([key, listing]) =>
    key.startsWith(prefix) && listing.status === 'loaded' ? listing.entries : []
  )
  return [...untrackedFiles(group), ...listed]
}

/** The untracked entries the panel lists that can be added to version control: a nested repository can't. */
export const addableUntracked = (group: GitGroup, open: OpenFolders): ChangedFile[] =>
  listedUntracked(group, open).filter((file) => !file.nestedRepository)

/** The group's untracked entries checked to add; one in a checked folder goes with the folder. */
export const chosenUntracked = (
  group: GitGroup,
  open: OpenFolders,
  toAdd: ReadonlySet<string>
): ChangedFile[] =>
  addableUntracked(group, open).filter((file) => toAdd.has(fileKey(group.root, file.path)))

/** Whether an untracked entry is checked to add, by itself or with a folder above it. */
export function untrackedCheckState(
  root: string,
  file: ChangedFile,
  toAdd: ReadonlySet<string>
): CheckState {
  // Adding a folder leaves a nested repository in it out.
  if (file.nestedRepository) return 'unchecked'
  const key = fileKey(root, file.path)
  if (toAdd.has(key) || foldersAbove(file.path).some((folder) => toAdd.has(fileKey(root, folder))))
    return 'checked'
  if (file.folder && withinFolder(toAdd, key).length > 0) return 'mixed'
  return 'unchecked'
}

/** The folders from the checked one holding `path` down to `path`, or null when none holds it. */
function givingWay(root: string, path: string, toAdd: ReadonlySet<string>): string[] | null {
  const above = foldersAbove(path)
  const holder = above.findIndex((folder) => toAdd.has(fileKey(root, folder)))
  return holder === -1 ? null : [...above.slice(holder), path]
}

/** Whether unchecking `path` would drop entries the panel can't name, in a folder not fully listed. */
export function uncheckBlocked(
  root: string,
  path: string,
  toAdd: ReadonlySet<string>,
  open: OpenFolders
): boolean {
  const chain = givingWay(root, path, toAdd)
  return (
    chain !== null &&
    chain.slice(0, -1).some((folder) => {
      const listing = open.get(fileKey(root, folder))
      return listing?.status !== 'loaded' || listing.more > 0
    })
  )
}

/** Checks or unchecks an untracked entry; unchecked inside a checked folder, the rest stays checked. */
export function toggleUntracked(
  root: string,
  path: string,
  toAdd: ReadonlySet<string>,
  open: OpenFolders
): Set<string> {
  const key = fileKey(root, path)
  const next = new Set(toAdd)
  if (next.delete(key)) return next
  const chain = givingWay(root, path, toAdd)
  if (chain === null) {
    for (const each of withinFolder(toAdd, key)) next.delete(each)
    next.add(key)
    return next
  }
  if (uncheckBlocked(root, path, toAdd, open)) return next
  next.delete(fileKey(root, chain[0] ?? path))
  chain.slice(0, -1).forEach((folder, index) => {
    const listing = open.get(fileKey(root, folder))
    if (listing?.status !== 'loaded') return
    for (const entry of listing.entries)
      if (entry.path !== chain[index + 1] && !entry.nestedRepository)
        next.add(fileKey(root, entry.path))
  })
  return next
}

/** The Unversioned Files row's check: every entry git lists checked, some of what is listed, or none. */
export function unversionedCheckState(group: GitGroup, toAdd: ReadonlySet<string>): CheckState {
  const own = untrackedFiles(group).filter((file) => !file.nestedRepository)
  if (own.length > 0 && own.every((file) => toAdd.has(fileKey(group.root, file.path))))
    return 'checked'
  const prefix = fileKey(group.root, '')
  return [...toAdd].some((key) => key.startsWith(prefix)) ? 'mixed' : 'unchecked'
}

/** Checks every untracked entry git lists for the group (a folder as a whole), or unchecks them all when all are. */
export function toggleAllUntracked(group: GitGroup, toAdd: ReadonlySet<string>): Set<string> {
  const prefix = fileKey(group.root, '')
  const next = new Set([...toAdd].filter((key) => !key.startsWith(prefix)))
  if (unversionedCheckState(group, toAdd) !== 'checked')
    for (const file of untrackedFiles(group))
      if (!file.nestedRepository) next.add(fileKey(group.root, file.path))
  return next
}

/** `open` without the folder at `key` and every folder unfolded inside it. */
export function foldFolder(open: OpenFolders, key: string): Map<string, FolderListing> {
  const gone = new Set(withinFolder(open.keys(), key))
  return new Map([...open].filter(([each]) => !gone.has(each)))
}

/** The unfolded folders still listed after a status read, by git or by a parent folder still there. */
export function stillListed(groups: readonly GitGroup[], open: OpenFolders): Set<string> {
  const listed = new Set<string>()
  for (const group of groups)
    for (const file of untrackedFiles(group))
      if (file.folder) listed.add(fileKey(group.root, file.path))
  const kept = new Set<string>()
  // A folder counts once its parent does, so a pass per level settles it.
  let grew = true
  while (grew) {
    grew = false
    for (const [key, listing] of open) {
      if (kept.has(key) || !listed.has(key)) continue
      kept.add(key)
      grew = true
      if (listing.status === 'loaded') {
        const root = key.slice(0, key.indexOf('\0'))
        for (const entry of listing.entries) if (entry.folder) listed.add(fileKey(root, entry.path))
      }
    }
  }
  return kept
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** "1 file", "2 folders, 3 files": a nested repository counts as a folder. */
export function entryCount(files: readonly ChangedFile[]): string {
  const folders = files.filter((file) => file.folder || file.nestedRepository).length
  const plain = files.length - folders
  if (folders === 0) return count(plain, 'file')
  return plain === 0
    ? count(folders, 'folder')
    : `${count(folders, 'folder')}, ${count(plain, 'file')}`
}
