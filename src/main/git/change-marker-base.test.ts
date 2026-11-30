import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { baseTextAgainst, changeMarkerBase } from './change-marker-base'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-markers-')))
const repo = join(root, 'repo')
const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM }

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
const write = (path: string, text: string | Buffer): void => writeFileSync(join(repo, path), text)

beforeAll(() => {
  const config = join(root, 'gitconfig')
  writeFileSync(
    config,
    '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n'
  )
  process.env.GIT_CONFIG_GLOBAL = config
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  execFileSync('git', ['init', '-q', repo])
  mkdirSync(join(repo, 'src'))
  write('src/app.ts', 'one\ntwo\n')
  write('image.bin', Buffer.from([0x89, 0x50, 0x00, 0x01]))
  write('.gitignore', 'build/\n')
  git('add', '.')
  git('commit', '-q', '-m', 'first')
  // The branch changes app.ts and adds added.ts; the working tree changes app.ts again.
  git('switch', '-q', '-c', 'feature')
  write('src/app.ts', 'one\nTWO\n')
  write('src/added.ts', 'new\n')
  git('add', '.')
  git('commit', '-q', '-m', 'feature work')
  write('src/app.ts', 'one\nTWO\nthree\n')
  write('src/staged.ts', 'staged\n')
  git('add', 'src/staged.ts')
  write('untracked.ts', 'mine\n')
  mkdirSync(join(repo, 'build'))
  write('build/out.js', 'built\n')
})

afterAll(() => {
  if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = saved.global
  if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
  else process.env.GIT_CONFIG_NOSYSTEM = saved.system
  rmSync(root, { recursive: true, force: true })
})

describe('changeMarkerBase', () => {
  it('compares with HEAD for uncommitted changes', async () => {
    expect(await changeMarkerBase(join(repo, 'src/app.ts'), 'head')).toEqual({
      status: 'text',
      text: 'one\nTWO\n'
    })
  })

  it("compares with where the branch left its pull request's base for the pull request's changes", async () => {
    expect(await baseTextAgainst(join(repo, 'src/app.ts'), 'main')).toEqual({
      status: 'text',
      text: 'one\ntwo\n'
    })
    // Added on the branch: all of it is new.
    expect(await baseTextAgainst(join(repo, 'src/added.ts'), 'main')).toEqual({
      status: 'text',
      text: ''
    })
    // A base that exists nowhere here leaves nothing to compare with.
    expect(await baseTextAgainst(join(repo, 'src/app.ts'), 'gone')).toEqual({ status: 'none' })
  })

  it('has no pull request markers without a pull request', async () => {
    // No GitHub origin here, so no pull request is looked up.
    expect(await changeMarkerBase(join(repo, 'src/app.ts'), 'pull-request')).toEqual({
      status: 'none'
    })
  })

  it('marks a staged new file as all added', async () => {
    expect(await changeMarkerBase(join(repo, 'src/staged.ts'), 'head')).toEqual({
      status: 'text',
      text: ''
    })
  })

  it('has no markers for untracked, ignored, binary and outside files', async () => {
    const outside = join(root, 'outside.txt')
    writeFileSync(outside, 'free\n')
    for (const file of [
      join(repo, 'untracked.ts'),
      join(repo, 'build/out.js'),
      join(repo, 'image.bin'),
      outside
    ]) {
      expect(await changeMarkerBase(file, 'head')).toEqual({ status: 'none' })
    }
  })
})
