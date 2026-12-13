import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import { EDITOR_IMAGE_LIMIT, type EditorImage, type EditorImageType } from '../../shared/editor-api'
import { resolveInsideRoots } from './path-containment'

const EXTENSIONS: Record<string, EditorImageType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}

const ascii = (bytes: Uint8Array, start: number, end: number): string =>
  String.fromCharCode(...bytes.subarray(start, end))

/** The image type a file's first bytes announce, among the raster types the preview shows. */
function signatureType(bytes: Uint8Array): EditorImageType | null {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (png.every((byte, index) => bytes[index] === byte)) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(ascii(bytes, 0, 6))) return 'image/gif'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp'
  return null
}

/**
 * The type of an image file named `path` starting with `bytes`: only when its extension and its
 * contents both say the same raster type, so neither a renamed SVG nor a renamed page gets through.
 */
function imageType(path: string, bytes: Uint8Array): EditorImageType | null {
  const named = EXTENSIONS[extname(path).toLowerCase()]
  return named !== undefined && signatureType(bytes) === named ? named : null
}

/**
 * A PNG, JPEG, GIF or WebP file inside `roots` after following every link, as a Markdown preview
 * shows it; null for any other file, a missing one, one outside them or one over the size limit.
 */
export async function readWorkspaceImage(
  path: string,
  roots: string[]
): Promise<EditorImage | null> {
  const real = await resolveInsideRoots(path, roots)
  if (real === null || EXTENSIONS[extname(real).toLowerCase()] === undefined) return null
  // Opened without following a link, so the file read is the one checked to be inside the roots, and
  // without blocking, so a named pipe is turned away rather than waited on.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await open(real, flags).catch(() => null)
  if (!file) return null
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > EDITOR_IMAGE_LIMIT) return null
    // No more than the size checked, should the file grow meanwhile.
    const bytes = new Uint8Array(info.size)
    let read = 0
    while (read < bytes.length) {
      const { bytesRead } = await file.read(bytes, read, bytes.length - read, read)
      if (bytesRead === 0) break
      read += bytesRead
    }
    const type = imageType(real, bytes.subarray(0, read))
    return type === null ? null : { bytes: bytes.subarray(0, read), type }
  } finally {
    await file.close()
  }
}
