import { expect, test } from '@playwright/test'
import { accessSync, constants } from 'node:fs'
import { mkdir, realpath, symlink } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { git } from './git-repository'
import { makeTempDir, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

/** The program the test's own PATH finds for `name`. */
function onPath(name: string): string {
  const found = (process.env['PATH'] ?? '')
    .split(delimiter)
    .map((folder) => join(folder, name))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  if (found === undefined) throw new Error(`${name} is not on PATH`)
  return found
}

/** Shaped like a token, as a remote, branch or folder could be named by mistake. */
const TOKEN = `ghp_${'Zz9Yy8Xx7W'.repeat(4)}`

/** Asks main for the repository's checkouts, as Launch agent does when it opens. */
const checkoutsOf = (host: string, repository: string): string =>
  `githubCheckouts(${JSON.stringify(host)}, ${JSON.stringify(repository)})`

/** What a call over the bridge answered, or the message it was refused with. */
const outcome = (call: string): string =>
  `window.desktop.${call}.then((answer) => answer, (error) => error.message)`

test('Launch agent offers only checkouts whose remotes name the repository, and starts nothing for what no signed-in account lists', async () => {
  const [dir, cleanup] = await makeTempDir('github-launch')
  const root = await realpath(dir)
  // git, sh and the login shell, nothing else: no gh, wherever the system keeps one.
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  for (const folder of [bin, home]) await mkdir(folder)
  for (const name of ['git', 'sh', 'bash']) await symlink(onPath(name), join(bin, name))
  const repository = async (path: string, remotes: Record<string, string>): Promise<string> => {
    const folder = join(root, path)
    await mkdir(folder, { recursive: true })
    git(folder, 'init', '-q', '-b', 'main')
    git(folder, 'commit', '-q', '--allow-empty', '-m', 'start')
    for (const [name, url] of Object.entries(remotes)) git(folder, 'remote', 'add', name, url)
    return folder
  }
  const tool = await repository('one/tool', { origin: 'git@github.com:Ada/Tool.git' })
  const feature = join(root, 'one', 'tool-feature')
  git(tool, 'worktree', 'add', '-q', '-b', 'fix/reply', feature)
  // A fork's checkout names the repository only as its upstream.
  const fork = await repository('two/fork', {
    origin: 'https://github.com/grace/tool.git',
    upstream: 'https://github.com/ada/tool'
  })
  // The same folder name is no match, nor is the same name on another host, nor no remote at all.
  const twin = await repository('three/tool', { origin: 'git@github.com:grace/other.git' })
  const tenant = await repository('four/tool', { origin: 'https://acme.ghe.com/ada/tool.git' })
  const bare = await repository('five/tool', {})
  // A folder inside a checkout isn't one, though git answers there with the checkout's remotes.
  const inside = join(tool, 'packages')
  await mkdir(inside)
  // A project opened through a link keeps the path the workspace names it by.
  const linked = join(root, 'linked')
  await symlink(await repository('six/real', { origin: 'https://github.com/ada/tool.git' }), linked)
  // Names shaped like a credential: the remote isn't used, the branch isn't shown, the folder isn't offered.
  const secretRemote = await repository('seven/remote', { [TOKEN]: 'https://github.com/ada/tool' })
  const secretBranch = await repository('seven/branch', {
    [TOKEN]: 'https://github.com/ada/tool',
    upstream: 'https://github.com/ada/tool'
  })
  git(secretBranch, 'checkout', '-q', '-b', TOKEN)
  const secretFolder = await repository(`seven/${TOKEN}`, {
    origin: 'https://github.com/ada/tool'
  })
  // A folder of repositories offers the one that matches, not itself.
  const service = await repository('eight/service', { origin: 'https://github.com/ada/tool' })
  await repository('eight/other', { origin: 'https://github.com/ada/other' })
  const several = join(root, 'eight')
  const [userData, cleanUserData] = await seedWorkspace([
    ...[
      tool,
      fork,
      twin,
      tenant,
      bare,
      inside,
      linked,
      secretRemote,
      secretBranch,
      secretFolder
    ].map((path) => ({ path, kind: 'project' as const })),
    { path: several, kind: 'project', multiRepo: true }
  ])
  try {
    await withApp(
      async (_app, page) => {
        const found = await page.evaluate<{ generation: number; checkouts: unknown }>(
          `window.desktop.${checkoutsOf('github.com', 'ada/tool')}`
        )
        expect(found.checkouts).toEqual([
          { project: tool, cwd: tool, name: 'tool', branch: 'main', remote: 'origin' },
          {
            project: tool,
            cwd: feature,
            name: 'tool-feature',
            branch: 'fix/reply',
            remote: 'origin'
          },
          { project: fork, cwd: fork, name: 'fork', branch: 'main', remote: 'upstream' },
          { project: linked, cwd: linked, name: 'linked', branch: 'main', remote: 'origin' },
          {
            project: secretBranch,
            cwd: secretBranch,
            name: 'branch',
            branch: null,
            remote: 'upstream'
          },
          { project: several, cwd: service, name: 'service', branch: 'main', remote: 'origin' }
        ])
        expect(
          await page.evaluate(`window.desktop.${checkoutsOf('acme.ghe.com', 'ada/tool')}`)
        ).toMatchObject({ checkouts: [{ cwd: tenant, remote: 'origin' }] })
        expect(
          await page.evaluate(`window.desktop.${checkoutsOf('github.com', 'ada/missing')}`)
        ).toMatchObject({ checkouts: [] })
        for (const call of [
          checkoutsOf('git.example.com', 'ada/tool'),
          checkoutsOf('github.com', 'ada/..'),
          checkoutsOf('github.com', 'ada/tool; touch pwned')
        ])
          expect(await page.evaluate(outcome(call))).toContain('Invalid GitHub repository.')

        // A checkout that matches isn't enough: main must list the item itself to prepare its launch.
        const prepare = (change: object): Promise<unknown> =>
          page.evaluate(
            outcome(
              `prepareGitHubLaunch(${JSON.stringify({
                account: { host: 'github.com', login: 'ada' },
                provider: 'hatfield',
                generation: found.generation,
                project: tool,
                cwd: tool,
                ...change
              })})`
            )
          )
        for (const source of [{ item: 'github.com/ada/tool#7' }, { security: 'ada/tool' }])
          expect(await prepare({ source })).toBeNull()
        // Neither a prompt nor a link is taken from the window.
        for (const change of [
          { source: { prompt: 'Do something else' } },
          { source: { security: 'https://example.com/ada/tool' } },
          { source: { item: 7 } },
          { account: { host: 'example.com', login: 'ada' }, source: { security: 'ada/tool' } },
          { source: { security: 'ada/tool' }, sandbox: 'box' }
        ])
          expect(await prepare(change)).toContain('Invalid GitHub launch request.')

        // Nothing starts that wasn't prepared, nor from an item and folder named at the launch.
        const launch = (github: unknown): Promise<unknown> =>
          page.evaluate(
            outcome(
              `launchAgent(${JSON.stringify({ provider: 'hatfield', target: { github }, cols: 80, rows: 24 })})`
            )
          )
        expect(await launch('3f2b8c1e-0000-4000-8000-000000000000')).toContain(
          'This launch was already used or is no longer valid.'
        )
        expect(
          await launch({ source: { security: 'ada/tool' }, project: tool, cwd: tool })
        ).toContain('Choose a project in the current workspace.')
      },
      {
        userDataDir: userData,
        env: { PATH: bin, HOME: home, SHELL: join(bin, 'bash') }
      }
    )
  } finally {
    await cleanUserData()
    await cleanup()
  }
})
