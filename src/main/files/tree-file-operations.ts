import { createReadStream } from 'node:fs'
import {
  chmod,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { TransferResult } from '../../shared/file-tree-api'
import { isPathInside, realRoots, resolveInsideRoots } from './path-containment'

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false
  )

/**
 * Where the entry at `path` really is, for changing the entry itself: its folder resolved inside
 * `roots`, its own name kept, so a link is renamed or trashed, not what it points at. Refuses a
 * root and any folder holding one, which would take a workspace folder or worktree with it.
 */
export async function resolveChangeableEntry(path: string, roots: string[]): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Expected an absolute path')
  const real = await realRoots(roots)
  const holdsRoot = (entry: string): boolean => real.some((root) => isPathInside(root, entry))
  const holding = `${basename(path)} is or holds a workspace folder or worktree`
  const itself = await resolveInsideRoots(path, roots)
  if (itself !== null && holdsRoot(itself)) throw new Error(holding)
  const folder = await resolveInsideRoots(dirname(path), roots)
  if (folder === null) throw new Error('Not inside the workspace')
  const entry = join(folder, basename(path))
  if (!(await exists(entry))) throw new Error(`${basename(path)} no longer exists`)
  if (holdsRoot(entry)) throw new Error(holding)
  return entry
}

/** Why `name` can't be a file or folder name, or null when it can. */
export function invalidEntryName(name: string): string | null {
  if (name.trim() === '') return 'A name is required'
  if (name === '.' || name === '..') return `"${name}" is not a valid name`
  if (/[/\\\0]/.test(name)) return 'A name cannot contain / or \\'
  return null
}

/** Renames the entry at `path` to `name` in the same folder and returns its new path; never replaces another entry. */
export async function renameEntry(path: string, name: string, roots: string[]): Promise<string> {
  const problem = invalidEntryName(name)
  if (problem !== null) throw new Error(problem)
  const entry = await resolveChangeableEntry(path, roots)
  const target = join(dirname(entry), name)
  if (target === entry) return join(dirname(path), name)
  const taken = await lstat(target).catch(() => null)
  // A case-only rename on a case-insensitive disk finds the entry itself under the new name.
  if (taken !== null && taken.ino !== (await lstat(entry)).ino) {
    throw new Error(`${name} already exists`)
  }
  await rename(entry, target)
  return join(dirname(path), name)
}

/**
 * Moves the entry at `path` to `target`, a new path in a folder inside `roots`, and returns
 * `target`; never replaces another entry.
 */
export async function moveEntry(path: string, target: string, roots: string[]): Promise<string> {
  if (!isAbsolute(target)) throw new Error('Expected an absolute target path')
  const name = basename(target)
  const problem = invalidEntryName(name)
  if (problem !== null) throw new Error(problem)
  const entry = await resolveChangeableEntry(path, roots)
  const folder = await resolveInsideRoots(dirname(target), roots)
  if (folder === null) throw new Error(`${dirname(target)} is not a folder in the workspace`)
  const destination = join(folder, name)
  // The name is taken by an empty entry of the same kind first, which fails if anything is there
  // and is all the move then replaces: checking and renaming would replace what came in between.
  const folderEntry = (await lstat(entry)).isDirectory()
  try {
    await (folderEntry ? mkdir(destination) : writeFile(destination, '', { flag: 'wx' }))
  } catch (error) {
    if (errorCode(error) === 'EEXIST') throw new Error(`${name} already exists`, { cause: error })
    throw error
  }
  try {
    await rename(entry, destination)
  } catch (error) {
    await (folderEntry ? rmdir(destination) : unlink(destination)).catch(() => undefined)
    if (errorCode(error) === 'EXDEV') {
      throw new Error(`${name} can't be moved to another disk`, { cause: error })
    }
    throw error
  }
  return target
}

/** The real folder `folder` names, when it is a folder inside `roots`. */
async function targetFolder(folder: string, roots: string[]): Promise<string> {
  const real = await resolveInsideRoots(folder, roots)
  if (real === null || !(await stat(real)).isDirectory())
    throw new Error(`${basename(folder)} is not a folder in the workspace`)
  return real
}

/** Refuses putting a folder inside itself, which would never end; a link is moved or copied as itself. */
async function refuseInsideItself(entry: string, folder: string): Promise<void> {
  if (!(await lstat(entry)).isDirectory()) return
  if (isPathInside(folder, await realpath(entry)))
    throw new Error(`${basename(entry)} can't be put inside itself`)
}

/**
 * Moves the entry at `path` into `folder` under its own name; never replaces another entry. An
 * entry already in `folder` is left where it is.
 */
export async function moveInto(path: string, folder: string, roots: string[]): Promise<string> {
  const entry = await resolveChangeableEntry(path, roots)
  const real = await targetFolder(folder, roots)
  if (dirname(entry) === real) return path
  await refuseInsideItself(entry, real)
  return moveEntry(path, join(folder, basename(path)), roots)
}

/** `name`, then `stem (1).ext`, `stem (2).ext`… as the names a copy tries in turn. */
function* copyNames(name: string, folder: boolean): Generator<string> {
  yield name
  const extension = folder ? '' : extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let n = 1; ; n++) yield `${stem} (${n})${extension}`
}

/** Runs `claim` on each name in turn until one isn't taken; returns that name and what `claim` gave. */
async function claimName<T>(
  name: string,
  folder: boolean,
  claim: (name: string) => Promise<T>
): Promise<[string, T]> {
  for (const each of copyNames(name, folder)) {
    try {
      return [each, await claim(each)]
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
    }
  }
  throw new Error(`No free name for ${name}`)
}

/**
 * Copies `source`, an entry anywhere, into the real folder `real` under the first free name: a copy
 * never replaces an entry. A link is copied as the link, as are links inside a copied folder.
 */
async function copyInto(source: string, real: string): Promise<string> {
  const info = await lstat(source)
  const name = basename(source)
  const mode = info.mode & 0o7777
  if (info.isSymbolicLink()) {
    const link = await readlink(source)
    const [chosen] = await claimName(name, false, (each) => symlink(link, join(real, each)))
    return chosen
  }
  if (info.isFile()) {
    // Written through the handle that claimed the name, so a link put there since isn't followed.
    const [chosen, output] = await claimName(name, false, (each) => open(join(real, each), 'wx'))
    try {
      await output.writeFile(createReadStream(source))
      await output.chmod(mode)
    } catch (error) {
      await rm(join(real, chosen), { force: true })
      throw error
    } finally {
      await output.close()
    }
    return chosen
  }
  if (!info.isDirectory()) throw new Error(`${name} is not a file or a folder`)
  // The free name is taken by an empty folder first, so nothing that comes in between is replaced.
  const [chosen] = await claimName(name, true, (each) => mkdir(join(real, each)))
  const destination = join(real, chosen)
  try {
    // Into the claimed folder child by child: cp refuses a folder that already exists.
    for (const child of await readdir(source)) {
      await cp(join(source, child), join(destination, child), {
        recursive: true,
        force: false,
        errorOnExist: true,
        verbatimSymlinks: true
      })
    }
    // Last, so a read-only folder is still filled.
    await chmod(destination, mode)
  } catch (error) {
    await rm(destination, { recursive: true, force: true })
    throw error
  }
  return chosen
}

/**
 * Copies the entry at `path`, inside `roots`, into `folder` and returns the copy's path; on a name
 * clash, even in its own folder, the copy takes the next free name.
 */
export async function copyEntry(path: string, folder: string, roots: string[]): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Expected an absolute path')
  const entry = await resolveChangeableEntry(path, roots)
  const real = await targetFolder(folder, roots)
  await refuseInsideItself(entry, real)
  return join(folder, await copyInto(entry, real))
}

/**
 * Copies `path`, an entry the user dropped from anywhere on disk, into `folder` inside `roots`;
 * only the target is held to the workspace.
 */
export async function copyInEntry(path: string, folder: string, roots: string[]): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Expected an absolute path')
  const real = await targetFolder(folder, roots)
  if (!(await exists(path))) throw new Error(`${basename(path)} no longer exists`)
  await refuseInsideItself(path, real)
  return join(folder, await copyInto(path, real))
}

const errorCode = (error: unknown): unknown =>
  error instanceof Error && 'code' in error ? error.code : undefined

/**
 * Creates an empty file or a folder named `name` in `folder` and returns its path. `name` may hold
 * `/`-separated folders, created as needed; the entry itself never replaces an existing one.
 */
export async function createEntry(
  folder: string,
  name: string,
  kind: 'file' | 'directory',
  roots: string[]
): Promise<string> {
  const names = name.split('/')
  for (const each of names) {
    const problem = invalidEntryName(each)
    if (problem !== null) throw new Error(problem)
  }
  let real = await resolveInsideRoots(folder, roots)
  if (real === null) throw new Error('Not inside the workspace')
  for (const each of names.slice(0, -1)) {
    const next = join(real, each)
    await mkdir(next).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    })
    // An existing link on the way must not lead out of the workspace.
    real = await resolveInsideRoots(next, roots)
    if (real === null || !(await stat(real)).isDirectory())
      throw new Error(`${each} is not a folder in the workspace`)
  }
  const last = names.at(-1) ?? name
  const target = join(real, last)
  if (await exists(target)) throw new Error(`${last} already exists`)
  if (kind === 'directory') await mkdir(target)
  else await writeFile(target, '', { flag: 'wx' })
  return join(folder, ...names)
}

/**
 * Runs `operate` on each of `paths` in turn, those inside another of them left out (they go along
 * with it); a failed entry doesn't stop the rest.
 */
export async function transferEach(
  paths: string[],
  operate: (path: string) => Promise<string>
): Promise<TransferResult> {
  const result: TransferResult = { paths: [], failures: [] }
  for (const path of outermostPaths(paths)) {
    try {
      result.paths.push(await operate(path))
    } catch (error) {
      result.failures.push({
        path,
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return result
}

/** `paths` without those inside another of them: trashing a folder takes what is in it along. */
export function outermostPaths(paths: string[]): string[] {
  const unique = [...new Set(paths)]
  return unique.filter(
    (path) => !unique.some((other) => other !== path && isPathInside(path, other))
  )
}
