import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { replaceInFile, replaceInText, type ReplaceOptions } from './replace-in-files'

const plain = (text: string, replacement: string, change: object = {}): ReplaceOptions => ({
  query: {
    text,
    regex: false,
    matchCase: true,
    wholeWord: false,
    fileMask: '',
    includeNonProject: false,
    scope: [],
    ...change
  },
  replacement,
  preserveCase: false
})

describe.skipIf(process.platform === 'win32')('replaceInText', () => {
  it('replaces only the matches asked for, taking the text and the replacement literally', async () => {
    const result = await replaceInText(
      'a.b a.b axb\n$1 a.b\n',
      [
        { line: 1, start: 4, end: 7 },
        { line: 2, start: 3, end: 6 }
      ],
      plain('a.b', '$1')
    )
    expect(result).toEqual({ text: 'a.b $1 axb\n$1 $1\n', count: 2 })
  })

  it("puts a regex match's groups, the whole match and dollar signs into the replacement", async () => {
    const result = await replaceInText(
      'key-12 rest',
      [{ line: 1, start: 0, end: 6 }],
      plain(String.raw`(\w+)\-(\d+)`, '$2_$1a [$&] $$5', { regex: true })
    )
    expect(result.text).toBe('12_keya [key-12] $5 rest')
  })

  it('takes a dollar sign that names no group as itself', async () => {
    const result = await replaceInText(
      'key',
      [{ line: 1, start: 0, end: 3 }],
      plain(String.raw`(\w+)`, '$this->value ${PATH} $$ $$1 $1 $&', { regex: true })
    )
    expect(result.text).toBe('$this->value ${PATH} $ $1 key key')
  })

  it("leaves a CRLF line's \\r out of what a group captures", async () => {
    const result = await replaceInText(
      'needle\r\nend\r\n',
      [{ line: 1, start: 0, end: 6 }],
      plain('(needle.*)', '[$1]', { regex: true })
    )
    expect(result).toEqual({ text: '[needle]\r\nend\r\n', count: 1 })
  })

  it('matches as ripgrep does, Unicode words included', async () => {
    const result = await replaceInText(
      'Größe = 1',
      [{ line: 1, start: 0, end: 5 }],
      plain(String.raw`\w+`, 'size', { regex: true })
    )
    expect(result.text).toBe('size = 1')
  })

  it('finds whole words and other cases as the search did, keeping the case of each match', async () => {
    const options: ReplaceOptions = {
      ...plain('needle', 'pin', { matchCase: false, wholeWord: true }),
      preserveCase: true
    }
    const result = await replaceInText(
      'Needle needles NEEDLE needle',
      [
        { line: 1, start: 0, end: 6 },
        { line: 1, start: 15, end: 21 },
        { line: 1, start: 22, end: 28 }
      ],
      options
    )
    expect(result).toEqual({ text: 'Pin needles PIN pin', count: 3 })
  })

  it('keeps CRLF line breaks and a byte order mark, counting columns without them', async () => {
    const result = await replaceInText(
      '\uFEFFtwo\r\ntwo two\r\nend',
      [
        { line: 1, start: 0, end: 3 },
        { line: 2, start: 4, end: 7 }
      ],
      plain('two', 'three')
    )
    expect(result.text).toBe('\uFEFFthree\r\ntwo three\r\nend')
  })

  it('counts only the matches still where the search found them', async () => {
    const result = await replaceInText(
      'moved needle\n',
      [
        { line: 1, start: 0, end: 6 },
        { line: 3, start: 0, end: 6 }
      ],
      plain('needle', 'pin')
    )
    expect(result).toEqual({ text: 'moved needle\n', count: 0 })
  })
})

describe.skipIf(process.platform === 'win32')('replaceInFile', () => {
  let dir: string
  let root: string

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-replace-')))
    root = join(dir, 'root')
    await mkdir(join(root, 'node_modules'), { recursive: true })
    await writeFile(join(root, 'a.txt'), 'needle\n')
    await writeFile(join(dir, 'secret.txt'), 'needle\n')
  })

  afterEach(() => rm(dir, { recursive: true, force: true }))

  const at = [{ line: 1, start: 0, end: 6 }]
  const options = plain('needle', 'pin')

  it('writes the replaced text to a file inside the workspace', async () => {
    const path = join(root, 'a.txt')
    expect(await replaceInFile({ path, matches: at }, options, [root])).toEqual({
      path,
      status: 'written',
      count: 1
    })
    expect(await readFile(path, 'utf8')).toBe('pin\n')
  })

  it("replaces in an open tab's unsaved text, leaving the file on disk alone", async () => {
    const path = join(root, 'a.txt')
    expect(
      await replaceInFile({ path, matches: at, text: 'needle edited\n' }, options, [root])
    ).toEqual({ path, status: 'edited', count: 1, text: 'pin edited\n' })
    expect(await readFile(path, 'utf8')).toBe('needle\n')
  })

  it('leaves a file alone when its matches moved since the search', async () => {
    const path = join(root, 'a.txt')
    await writeFile(path, '\nneedle\n')
    expect(await replaceInFile({ path, matches: at }, options, [root])).toEqual({
      path,
      status: 'failed',
      error: 'It changed since the search: search again.'
    })
    expect(await readFile(path, 'utf8')).toBe('\nneedle\n')
  })

  it('refuses files outside the workspace, through a link too', async () => {
    const link = join(root, 'link.txt')
    await symlink(join(dir, 'secret.txt'), link)
    for (const path of [join(dir, 'secret.txt'), link]) {
      expect(await replaceInFile({ path, matches: at }, options, [root])).toEqual({
        path,
        status: 'failed',
        error: 'Not inside the workspace.'
      })
    }
    expect(await readFile(join(dir, 'secret.txt'), 'utf8')).toBe('needle\n')
  })

  it('refuses read-only files and files in dependency folders', async () => {
    const locked = join(root, 'a.txt')
    await chmod(locked, 0o444)
    const dependency = join(root, 'node_modules', 'index.js')
    await writeFile(dependency, 'needle\n')
    expect(await replaceInFile({ path: locked, matches: at }, options, [root])).toMatchObject({
      status: 'failed',
      error: 'It is read-only.'
    })
    expect(await replaceInFile({ path: dependency, matches: at }, options, [root])).toMatchObject({
      status: 'failed',
      error: 'It is in a dependency folder, which is read-only here.'
    })
    expect(await readFile(locked, 'utf8')).toBe('needle\n')
    expect(await readFile(dependency, 'utf8')).toBe('needle\n')
  })
})
