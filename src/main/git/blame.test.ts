import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { blameText, parseBlamePorcelain } from './blame'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-blame-')))
const repo = join(root, 'repo')
const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM }

const git = (env: Record<string, string>, ...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } }).trim()
const write = (path: string, text: string): void => writeFileSync(join(repo, path), text)
const as = (name: string, date: string): Record<string, string> => ({
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_DATE: date,
  GIT_COMMITTER_DATE: date
})

let first = ''
let second = ''

beforeAll(() => {
  const config = join(root, 'gitconfig')
  writeFileSync(
    config,
    '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n'
  )
  process.env.GIT_CONFIG_GLOBAL = config
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  execFileSync('git', ['init', '-q', repo])
  write('app.ts', 'one\ntwo\nthree\n')
  git({}, 'add', '.')
  git(as('Ada', '2024-01-02T03:04:05Z'), 'commit', '-q', '-m', 'Start the app')
  first = git({}, 'rev-parse', 'HEAD')
  write('app.ts', 'one\nTWO\nthree\n')
  git({}, 'add', '.')
  git(
    as('Grace', '2024-05-06T07:08:09Z'),
    'commit',
    '-q',
    '-m',
    'Shout the second line\n\nIt was too quiet.'
  )
  second = git({}, 'rev-parse', 'HEAD')
  write('untracked.ts', 'mine\n')
})

afterAll(() => {
  if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
  else process.env.GIT_CONFIG_GLOBAL = saved.global
  if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
  else process.env.GIT_CONFIG_NOSYSTEM = saved.system
  rmSync(root, { recursive: true, force: true })
})

describe('blameText', () => {
  it("names each line's commit, its author, time and whole message", async () => {
    expect(await blameText(join(repo, 'app.ts'), 'one\nTWO\nthree\n')).toEqual({
      status: 'blame',
      commits: {
        [first]: {
          hash: first,
          author: 'Ada',
          authorTime: Date.parse('2024-01-02T03:04:05Z'),
          summary: 'Start the app',
          message: 'Start the app'
        },
        [second]: {
          hash: second,
          author: 'Grace',
          authorTime: Date.parse('2024-05-06T07:08:09Z'),
          summary: 'Shout the second line',
          message: 'Shout the second line\n\nIt was too quiet.'
        }
      },
      lines: [first, second, first]
    })
  })

  it("blames the editor's unsaved text: edited and new lines aren't committed yet", async () => {
    const blame = await blameText(join(repo, 'app.ts'), 'one\nTWO!\nthree\nfour')
    expect(blame.status === 'blame' && blame.lines).toEqual([first, null, first, null])
  })

  it('has nothing for untracked, binary and outside files', async () => {
    const outside = join(root, 'outside.txt')
    writeFileSync(outside, 'free\n')
    expect(await blameText(join(repo, 'untracked.ts'), 'mine\n')).toEqual({ status: 'none' })
    expect(await blameText(outside, 'free\n')).toEqual({ status: 'none' })
    expect(await blameText(join(repo, 'app.ts'), 'one\0two\n')).toEqual({ status: 'none' })
  })
})

describe('parseBlamePorcelain', () => {
  it("reads a commit's fields once and every line after, and boundary lines like any other", () => {
    const a = 'a'.repeat(40)
    const zero = '0'.repeat(40)
    const output = [
      `${a} 1 1 2`,
      'author Ada',
      'author-time 1700000000',
      'summary First',
      'boundary',
      'filename f.ts',
      '\tsummary in the text is not a field',
      `${a} 2 2`,
      '\tsecond',
      `${zero} 3 3 1`,
      'author Not Committed Yet',
      'author-time 1800000000',
      'summary Version of f.ts from f.ts',
      'filename f.ts',
      '\tthird',
      ''
    ].join('\n')
    expect(parseBlamePorcelain(output)).toEqual({
      commits: new Map([
        [a, { hash: a, author: 'Ada', authorTime: 1_700_000_000_000, summary: 'First' }]
      ]),
      lines: [a, a, null]
    })
  })
})
