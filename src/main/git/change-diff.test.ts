import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { changeDiff } from './change-diff'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-change-diff-')))
const repo = join(root, 'repo')
const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM }

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })

// git runs with the process environment: a config of our own, never the user's.
beforeAll(() => {
  const config = join(root, 'gitconfig')
  writeFileSync(
    config,
    '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n'
  )
  process.env.GIT_CONFIG_GLOBAL = config
  process.env.GIT_CONFIG_NOSYSTEM = '1'
})

afterAll(() => {
  if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = saved.global
  if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
  else process.env.GIT_CONFIG_NOSYSTEM = saved.system
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  rmSync(repo, { recursive: true, force: true })
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(repo, 'old.txt'), 'kept\nlines\nhere\n')
  git('add', '.')
  git('commit', '-q', '-m', 'first')
})

describe('changeDiff', () => {
  it('compares HEAD with the working tree', async () => {
    writeFileSync(join(repo, 'a.txt'), 'one\nTWO\n')
    expect(await changeDiff(repo, 'a.txt')).toEqual({
      status: 'text',
      original: 'one\ntwo\n',
      modified: 'one\nTWO\n'
    })
  })

  it('reads a renamed file from where it came from', async () => {
    git('mv', 'old.txt', 'new.txt')
    writeFileSync(join(repo, 'new.txt'), 'kept\nlines\nthere\n')
    expect(await changeDiff(repo, 'new.txt')).toEqual({
      status: 'text',
      original: 'kept\nlines\nhere\n',
      modified: 'kept\nlines\nthere\n'
    })
  })

  it('has an empty side for a deleted or an untracked file', async () => {
    unlinkSync(join(repo, 'a.txt'))
    writeFileSync(join(repo, 'fresh.txt'), 'fresh\n')
    expect(await changeDiff(repo, 'a.txt')).toEqual({
      status: 'text',
      original: 'one\ntwo\n',
      modified: ''
    })
    expect(await changeDiff(repo, 'fresh.txt')).toEqual({
      status: 'text',
      original: '',
      modified: 'fresh\n'
    })
  })

  it('has an empty side for a file deleted with its folder', async () => {
    mkdirSync(join(repo, 'feature'))
    writeFileSync(join(repo, 'feature', 'b.txt'), 'b\n')
    git('add', '.')
    git('commit', '-q', '-m', 'feature')
    rmSync(join(repo, 'feature'), { recursive: true })
    expect(await changeDiff(repo, 'feature/b.txt')).toEqual({
      status: 'text',
      original: 'b\n',
      modified: ''
    })
  })

  it('says a binary file has no text to compare', async () => {
    writeFileSync(join(repo, 'a.txt'), Buffer.from([0x50, 0x4e, 0x47, 0x00, 0x01]))
    expect(await changeDiff(repo, 'a.txt')).toEqual({ status: 'binary' })
  })

  it('shows a link as its target, never what it leads to outside the repository', async () => {
    writeFileSync(join(root, 'secret.txt'), 'secret\n')
    symlinkSync(join(root, 'secret.txt'), join(repo, 'link'))
    expect(await changeDiff(repo, 'link')).toEqual({
      status: 'text',
      original: '',
      modified: join(root, 'secret.txt')
    })
  })

  it('refuses a path outside the repository', async () => {
    await expect(changeDiff(repo, '../secret.txt')).rejects.toThrow(
      '../secret.txt is outside the repository.'
    )
  })
})
