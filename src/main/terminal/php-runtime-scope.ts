import { randomUUID } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'

const SCOPE_PREFIX = 'hatfield-360-php-'
const SCOPE_INI = 'zz-hatfield-360-scope.ini'
const PRIVATE_MODE = 0o700

class PhpRuntimeScopeError extends Error {}

export type PhpRuntimeScope = {
  /** The private directory owned by this scope, as a canonical real path. */
  readonly root: string
  /** The value given to PHP's sys_temp_dir. */
  readonly tempDir: string
  /** Appended to PHP's ini scan directories. */
  readonly iniDir: string
  readonly identity: { readonly dev: bigint; readonly ino: bigint; readonly uid: number }
}

/**
 * What the managed worker's process owner has proven about its tree, from #318's identity-checked
 * termination. Only a proven exit or no-spawn lets the scope go; everything else fails closed.
 */
export type PhpRuntimeScopeExit =
  | { readonly verified: 'tree-exited' }
  | { readonly verified: 'not-spawned' }
  | { readonly verified: 'unknown' }

const released = new WeakSet<PhpRuntimeScope>()

/** Appends `iniDir` after the value the shell gives PHP, without replacing PHP's normal scan config. */
export function composePhpIniScanDir(inherited: string | undefined, iniDir: string): string {
  if (inherited === undefined) return `${delimiter}${iniDir}`
  if (inherited === '') return iniDir
  return `${inherited}${delimiter}${iniDir}`
}

/** Allocates a private, empty scope and writes the only ini PHP reads from it. */
export async function allocatePhpRuntimeScope(baseDir: string): Promise<PhpRuntimeScope> {
  if (!isAbsolute(baseDir)) throw new PhpRuntimeScopeError('The scope base must be absolute.')
  const created = await mkdtemp(join(baseDir, SCOPE_PREFIX))
  let root = created
  try {
    await chmod(created, PRIVATE_MODE)
    root = await realpath(created)
    if (/[\\"\r\n\0]/.test(root))
      throw new PhpRuntimeScopeError('The scope path cannot be written in PHP configuration.')
    const tempDir = join(root, 'tmp')
    const iniDir = join(root, 'ini')
    await mkdir(tempDir, { mode: PRIVATE_MODE })
    await mkdir(iniDir, { mode: PRIVATE_MODE })
    await chmod(tempDir, PRIVATE_MODE)
    await chmod(iniDir, PRIVATE_MODE)
    await writeFile(join(iniDir, SCOPE_INI), `sys_temp_dir="${tempDir}"\n`, { mode: 0o600 })
    const info = await lstat(root, { bigint: true })
    const uid = process.getuid?.()
    if (!info.isDirectory() || uid === undefined || info.uid !== BigInt(uid))
      throw new PhpRuntimeScopeError('The scope folder could not be owned privately.')
    return Object.freeze({
      root,
      tempDir,
      iniDir,
      identity: Object.freeze({ dev: info.dev, ino: info.ino, uid: Number(info.uid) })
    })
  } catch (error) {
    await removeTree(root).catch(() => undefined)
    throw error
  }
}

/** Removes the exact scope this handle allocated, once its process owner has proven it may go. */
export async function releasePhpRuntimeScope(
  scope: PhpRuntimeScope,
  exit: PhpRuntimeScopeExit
): Promise<void> {
  if (exit.verified === 'unknown')
    throw new PhpRuntimeScopeError('The worker process tree was not verified as exited.')
  if (released.has(scope)) return
  const current = await realpath(scope.root).catch(() => null)
  if (current !== scope.root) throw new PhpRuntimeScopeError('The scope folder is no longer ours.')
  const info = await lstat(scope.root, { bigint: true })
  if (
    !info.isDirectory() ||
    info.dev !== scope.identity.dev ||
    info.ino !== scope.identity.ino ||
    info.uid !== BigInt(scope.identity.uid)
  )
    throw new PhpRuntimeScopeError('The scope folder is no longer ours.')
  const quarantined = join(dirname(scope.root), `.reclaim-${randomUUID()}`)
  await rename(scope.root, quarantined)
  const moved = await lstat(quarantined, { bigint: true }).catch(() => null)
  if (
    !moved?.isDirectory() ||
    moved.dev !== scope.identity.dev ||
    moved.ino !== scope.identity.ino ||
    moved.uid !== BigInt(scope.identity.uid)
  ) {
    await rename(quarantined, scope.root).catch(() => undefined)
    throw new PhpRuntimeScopeError('The scope folder changed while it was being reclaimed.')
  }
  try {
    await removeTree(quarantined)
  } catch (error) {
    throw new PhpRuntimeScopeError(
      error instanceof Error ? error.message : 'The scope folder could not be reclaimed.'
    )
  }
  released.add(scope)
}

async function removeTree(path: string): Promise<void> {
  const info = await lstat(path)
  if (!info.isDirectory()) {
    await unlink(path)
    return
  }
  for (const name of await readdir(path)) await removeTree(join(path, name))
  await rmdir(path)
}
