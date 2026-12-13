import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { afterAll, afterEach, describe, expect, it, onTestFailed } from 'vitest'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { WorktreeStore } from './worktree-store'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hatfield-worktree-store-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args
    ],
    { cwd, stdio: 'ignore' }
  )
}

function makeRepo(name: string): string {
  const repo = join(root, name)
  git(root, 'init', '-q', '-b', 'main', repo)
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  return repo
}

let store: WorktreeStore | null = null
afterEach(() => {
  void store?.setFolders([])
  store = null
})

async function follow(folder: string): Promise<WorktreeStore> {
  store = new WorktreeStore()
  await store.setFolders([{ path: folder, multiRepo: false }])
  return store
}

/** The linked worktrees' folder names listed for the one project, or its status. */
function listed(projects: ProjectWorktrees[]): string[] | string {
  const project = projects[0]
  if (project?.status !== 'git') return project?.status ?? 'none'
  return project.worktrees.filter((worktree) => !worktree.project).map((worktree) => worktree.name)
}

/**
 * Resolves once the store reports `expected` to its listeners (or already lists it): the store
 * follows git through file system events, so each step waits for that report, never a fixed time.
 */
function reports(watched: WorktreeStore, expected: string[] | string): Promise<void> {
  return new Promise((resolve) => {
    let reported = false
    const seen: (string[] | string)[] = []
    // A report that never comes ends the test at its timeout: name what the store listed instead.
    onTestFailed(() => {
      if (!reported)
        console.error(
          `Waited for ${JSON.stringify(expected)}; the store listed ${JSON.stringify(seen)}`
        )
    })
    const check = (projects: ProjectWorktrees[]): void => {
      const listing = listed(projects)
      seen.push(listing)
      if (!isDeepStrictEqual(listing, expected)) return
      reported = true
      stop()
      resolve()
    }
    const stop = watched.onChange(check)
    check(watched.view())
  })
}

describe('WorktreeStore follows git', () => {
  it('keeps finding worktrees after the last linked one was removed', async () => {
    const repo = makeRepo('readd')
    const watched = await follow(repo)
    git(repo, 'worktree', 'add', '-q', '--detach', join(root, 'readd-a'))
    await reports(watched, ['readd-a'])
    expect(listed(watched.view())).toEqual(['readd-a'])
    // Removing the last one deletes .git/worktrees; adding recreates it.
    git(repo, 'worktree', 'remove', join(root, 'readd-a'))
    await reports(watched, [])
    expect(listed(watched.view())).toEqual([])
    git(repo, 'worktree', 'add', '-q', '--detach', join(root, 'readd-b'))
    await reports(watched, ['readd-b'])
    expect(listed(watched.view())).toEqual(['readd-b'])
    git(repo, 'worktree', 'add', '-q', '--detach', join(root, 'readd-c'))
    await reports(watched, ['readd-b', 'readd-c'])
    expect(listed(watched.view())).toEqual(['readd-b', 'readd-c'])
  })

  it('recovers when a broken repository is fixed, also one broken before it was followed', async () => {
    const repo = makeRepo('broken')
    const head = join(repo, '.git', 'HEAD')
    const watched = await follow(repo)
    writeFileSync(head, 'not a ref\n')
    await reports(watched, 'error')
    expect(listed(watched.view())).toBe('error')
    writeFileSync(head, 'ref: refs/heads/main\n')
    await reports(watched, [])
    expect(listed(watched.view())).toEqual([])

    writeFileSync(head, 'not a ref\n')
    const later = await follow(repo)
    expect(listed(later.view())).toBe('error')
    writeFileSync(head, 'ref: refs/heads/main\n')
    await reports(later, [])
    expect(listed(later.view())).toEqual([])
  })

  it("sees a bare repository's first linked worktree", async () => {
    const bare = join(root, 'bare.git')
    git(root, 'init', '-q', '--bare', '-b', 'main', bare)
    const seed = makeRepo('seed')
    git(seed, 'push', '-q', bare, 'main')
    const watched = await follow(bare)
    expect(listed(watched.view())).toEqual([])
    git(bare, 'worktree', 'add', '-q', '--detach', join(root, 'bare-feature'))
    await reports(watched, ['bare-feature'])
    expect(listed(watched.view())).toEqual(['bare-feature'])
  })
})
