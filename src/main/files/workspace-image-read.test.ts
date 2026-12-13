import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EDITOR_IMAGE_LIMIT } from '../../shared/editor-api'
import { readWorkspaceImage } from './workspace-image-read'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from('WEBPVP8 ')
])
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

describe('readWorkspaceImage', () => {
  let dir: string
  let root: string

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-image-read-')))
    root = join(dir, 'app')
    await mkdir(join(root, 'docs'), { recursive: true })
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('reads PNG, JPEG, GIF and WebP files inside the roots, typed by their contents', async () => {
    const files: [string, Buffer, string][] = [
      ['shot.png', PNG, 'image/png'],
      ['photo.JPG', JPEG, 'image/jpeg'],
      ['anim.gif', GIF, 'image/gif'],
      ['my pic.webp', WEBP, 'image/webp']
    ]
    for (const [name, bytes, type] of files) {
      await writeFile(join(root, 'docs', name), bytes)
      expect(await readWorkspaceImage(join(root, 'docs', name), [root])).toEqual({
        bytes: new Uint8Array(bytes),
        type
      })
    }
  })

  it('refuses SVG, and a file whose contents are not the image type its extension names', async () => {
    const files: [string, Buffer][] = [
      ['vector.svg', SVG],
      ['spoofed.png', SVG],
      ['renamed.png', JPEG],
      ['page.html', PNG]
    ]
    for (const [name, bytes] of files) {
      await writeFile(join(root, name), bytes)
      expect([name, await readWorkspaceImage(join(root, name), [root])]).toEqual([name, null])
    }
  })

  it('refuses images outside the roots, reached by .. or through a link', async () => {
    await writeFile(join(dir, 'outside.png'), PNG)
    await symlink(join(dir, 'outside.png'), join(root, 'linked.png'))
    expect(await readWorkspaceImage(join(root, '..', 'outside.png'), [root])).toBeNull()
    expect(await readWorkspaceImage(join(root, 'linked.png'), [root])).toBeNull()
    expect(await readWorkspaceImage('docs/shot.png', [root])).toBeNull()
  })

  it('refuses an image over the size limit, a folder, a named pipe and a missing file', async () => {
    await writeFile(join(root, 'huge.png'), PNG)
    await truncate(join(root, 'huge.png'), EDITOR_IMAGE_LIMIT + 1)
    await mkdir(join(root, 'folder.png'))
    // Nothing ever writes to it: opening it to read must not wait for a writer.
    execFileSync('mkfifo', [join(root, 'pipe.png')])
    expect(await readWorkspaceImage(join(root, 'pipe.png'), [root])).toBeNull()
    expect(await readWorkspaceImage(join(root, 'huge.png'), [root])).toBeNull()
    expect(await readWorkspaceImage(join(root, 'folder.png'), [root])).toBeNull()
    expect(await readWorkspaceImage(join(root, 'gone.png'), [root])).toBeNull()
  })
})
