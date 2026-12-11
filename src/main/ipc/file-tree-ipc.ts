import { clipboard, shell, type WebContents } from 'electron'
import { FILE_TREE_CHANNELS } from '../../shared/file-tree-api'
import { listDirectory } from '../files/directory-listing'
import { DirectoryWatchers } from '../files/directory-watchers'
import { fileRoots } from '../files/file-roots'
import { followExcludedFolders } from '../files/project-watch'
import { resolveInsideRoots, rootRelativePath } from '../files/path-containment'
import {
  copyEntry,
  copyInEntry,
  createEntry,
  moveEntry,
  moveInto,
  transferEach,
  outermostPaths,
  renameEntry,
  resolveChangeableEntry
} from '../files/tree-file-operations'
import { handleTrusted } from './trusted-ipc'

/** More expanded folders than any tree shows; a longer list is a bug or abuse. */
const MAX_WATCHED = 2000

const rootPaths = async (): Promise<string[]> =>
  (await fileRoots.current()).map((root) => root.path)

/** The path, once it is known to exist inside the workspace's roots. */
async function workspacePath(path: unknown, roots: string[]): Promise<string> {
  if (typeof path !== 'string' || path === '') throw new Error('Expected a path')
  if ((await resolveInsideRoots(path, roots)) === null) throw new Error('Not inside the workspace')
  return path
}

/** More entries than one drop or paste carries; a longer list is a bug or abuse. */
const MAX_TRANSFERRED = 10_000

/** The paths and target folder of a move or copy, checked for shape; each operation checks the paths themselves. */
function transferRequest(paths: unknown, folder: unknown): { paths: string[]; folder: string } {
  if (
    !Array.isArray(paths) ||
    paths.length > MAX_TRANSFERRED ||
    !paths.every((path): path is string => typeof path === 'string' && path !== '') ||
    typeof folder !== 'string' ||
    folder === ''
  ) {
    throw new Error('Expected a list of paths and a folder')
  }
  return { paths, folder }
}

const isLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 1

/** A reference's `:12` or `:12-15`; nothing without lines. */
function lineSuffix(lines: unknown): string {
  if (lines === undefined) return ''
  if (typeof lines !== 'object' || lines === null || !('start' in lines) || !('end' in lines)) {
    throw new Error('Expected a line range')
  }
  const { start, end } = lines
  if (!isLine(start) || !isLine(end) || end < start) throw new Error('Expected a line range')
  return start === end ? `:${start}` : `:${start}-${end}`
}

export function registerFileTreeIpc(): void {
  followExcludedFolders({
    paths: () => fileRoots.excludedPaths(),
    onChange: (listener) => fileRoots.onChange(listener)
  })
  const windows = new Map<WebContents, { watchers: DirectoryWatchers; paths: string[] }>()

  handleTrusted(FILE_TREE_CHANNELS.list, async (_event, path) => {
    if (typeof path !== 'string' || path === '') throw new Error('listDirectory expects a path')
    return listDirectory(path, await fileRoots.current())
  })

  handleTrusted(FILE_TREE_CHANNELS.watch, async (event, paths) => {
    if (
      !Array.isArray(paths) ||
      paths.length > MAX_WATCHED ||
      !paths.every((path): path is string => typeof path === 'string' && path !== '')
    ) {
      throw new Error('watchDirectories expects a list of paths')
    }
    const sender = event.sender
    let entry = windows.get(sender)
    if (!entry) {
      const watchers = new DirectoryWatchers((changed) => {
        if (!sender.isDestroyed()) sender.send(FILE_TREE_CHANNELS.changed, changed)
      })
      entry = { watchers, paths: [] }
      windows.set(sender, entry)
      sender.once('destroyed', () => {
        watchers.close()
        windows.delete(sender)
      })
    }
    entry.paths = paths
    await entry.watchers.set(paths, await rootPaths())
  })

  handleTrusted(FILE_TREE_CHANNELS.copyPath, async (_event, path, form, lines) => {
    if (form !== 'absolute' && form !== 'relative') throw new Error('Unknown path form')
    const suffix = lineSuffix(lines)
    const roots = await rootPaths()
    const checked = await workspacePath(path, roots)
    const text = form === 'absolute' ? checked : rootRelativePath(checked, roots)
    if (text === null) throw new Error('A root folder has no relative path')
    return clipboard.writeText(text + suffix)
  })

  handleTrusted(FILE_TREE_CHANNELS.reveal, async (_event, path) => {
    shell.showItemInFolder(await workspacePath(path, await rootPaths()))
  })

  handleTrusted(FILE_TREE_CHANNELS.trash, async (_event, paths) => {
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.length > MAX_WATCHED ||
      !paths.every((path): path is string => typeof path === 'string' && path !== '')
    ) {
      throw new Error('trashPaths expects a list of paths')
    }
    const roots = await rootPaths()
    // Every path is checked before anything moves, so a refused one leaves the rest in place.
    const entries = await Promise.all(paths.map((path) => resolveChangeableEntry(path, roots)))
    // A folder selected with what is in it: once the folder is gone, its contents can't be trashed.
    for (const entry of outermostPaths(entries)) await shell.trashItem(entry)
  })

  handleTrusted(FILE_TREE_CHANNELS.rename, async (_event, path, name) => {
    if (typeof path !== 'string' || typeof name !== 'string') {
      throw new Error('renamePath expects a path and a name')
    }
    return renameEntry(path, name, await rootPaths())
  })

  handleTrusted(FILE_TREE_CHANNELS.move, async (_event, path, target) => {
    if (typeof path !== 'string' || typeof target !== 'string') {
      throw new Error('movePath expects a path and a target path')
    }
    return moveEntry(path, target, await rootPaths())
  })

  handleTrusted(FILE_TREE_CHANNELS.moveInto, async (_event, paths, folder) => {
    const request = transferRequest(paths, folder)
    const roots = await rootPaths()
    return transferEach(request.paths, (path) => moveInto(path, request.folder, roots))
  })

  handleTrusted(FILE_TREE_CHANNELS.copyInto, async (_event, paths, folder) => {
    const request = transferRequest(paths, folder)
    const roots = await rootPaths()
    return transferEach(request.paths, (path) => copyEntry(path, request.folder, roots))
  })

  handleTrusted(FILE_TREE_CHANNELS.copyIn, async (_event, paths, folder) => {
    const request = transferRequest(paths, folder)
    const roots = await rootPaths()
    return transferEach(request.paths, (path) => copyInEntry(path, request.folder, roots))
  })

  handleTrusted(FILE_TREE_CHANNELS.create, async (_event, folder, name, kind) => {
    if (
      typeof folder !== 'string' ||
      typeof name !== 'string' ||
      (kind !== 'file' && kind !== 'directory')
    ) {
      throw new Error('createEntry expects a folder, a name and a kind')
    }
    return createEntry(folder, name, kind, await rootPaths())
  })

  // A folder leaving the workspace stops being watched.
  fileRoots.onChange(() => {
    void rootPaths().then((roots) => {
      for (const { watchers, paths } of windows.values()) void watchers.set(paths, roots)
    })
  })
}
