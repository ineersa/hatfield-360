import { posix } from 'node:path'

/** Most folders one workspace folder can exclude: the file is user-editable. */
const MAX_EXCLUDED = 1000

/** `path` as an excluded folder is stored: relative to its workspace folder, `/`-separated, normalized; null when it can't be one. */
export function excludedFolderPath(path: unknown): string | null {
  if (typeof path !== 'string' || path === '' || path.length > 4096 || path.includes('\0'))
    return null
  if (path.includes('\\') || posix.isAbsolute(path)) return null
  const normal = posix.normalize(path).replace(/\/+$/, '')
  if (normal === '.' || normal === '..' || normal.startsWith('../')) return null
  return normal
}

/** The excluded folders a workspace file lists for one folder, the unusable ones dropped. */
export function parseExcludedFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const paths = value.slice(0, MAX_EXCLUDED).map(excludedFolderPath)
  return [...new Set(paths.filter((path) => path !== null))].toSorted()
}
