import { spawn } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GITHUB_AUTH_ENV } from '../github/attention-brief'
import type { ShellCommand } from '../terminal/default-shell'
import {
  briefAgentCommand,
  chatAgentCommand,
  hatfieldAgentCommand,
  writeClaudeShim
} from './chat-agent-launch'

/** Bash with startup files, whatever the developer's own shell is. */
const BASH = { file: '/bin/bash', args: [] }
/** As macOS starts it, where Bash 3.2 closes the low file descriptors. */
const LOGIN_BASH = { file: '/bin/bash', args: ['-l'] }
/** The default shell of macOS, as it starts there. */
const LOGIN_ZSH = { file: '/bin/zsh', args: ['-l'] }

function run(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; input: string }
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ stdout, stderr, code }))
    child.stdin.end(options.input)
  })
}

async function withRoot(test: (root: string) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-shim-')))
  try {
    await test(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('writeClaudeShim', () => {
  it('runs the whole profile in the session folder, untouched by what shell startup files do', async () => {
    await withRoot(async (root) => {
      const home = join(root, 'home')
      const session = join(root, 'session')
      const script = join(root, 'claude.mjs')
      await mkdir(home)
      await mkdir(session)
      // Each line is something real startup files do: print, export a key, cd, prompt for input.
      await writeFile(
        join(home, '.bashrc'),
        'echo startup-noise\nexport ANTHROPIC_API_KEY=from-startup\ncd /\nread -r eaten || true\n'
      )
      await writeFile(
        script,
        `import { readFileSync } from 'node:fs'
console.log(JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  key: process.env.ANTHROPIC_API_KEY ?? null,
  stdin: readFileSync(0, 'utf8')
}))\n`
      )
      const profile = { executable: process.execPath, args: [script, "it's wrapped", '~/x'] }
      const shim = await writeClaudeShim(profile, join(root, 'shims'), BASH)
      expect((await stat(shim)).mode & 0o777).toBe(0o700)
      const { stdout, stderr, code } = await run(shim, ['--output-format', 'stream-json'], {
        cwd: session,
        env: { ...process.env, HOME: home },
        input: '{"protocol":"first message"}\n'
      })
      expect(code).toBe(0)
      expect(JSON.parse(stdout)).toEqual({
        args: ["it's wrapped", expect.stringMatching(/[\\/]x$/), '--output-format', 'stream-json'],
        cwd: session,
        key: null,
        stdin: '{"protocol":"first message"}\n'
      })
      expect(stderr).toContain('startup-noise')
    })
  })

  it('carries the protocol through a login Bash too', async () => {
    await withRoot(async (root) => {
      for (const name of ['.bash_profile', '.bashrc'])
        await writeFile(join(root, name), 'echo startup-noise\nread -r eaten || true\n')
      const shim = await writeClaudeShim(
        { executable: '/bin/cat', args: ['-'] },
        join(root, 'shims'),
        LOGIN_BASH
      )
      const input = '{"protocol":"first message"}\n'
      const env = { ...process.env, HOME: root, SHLVL: undefined }
      const { stdout, stderr, code } = await run(shim, [], { cwd: root, env, input })
      expect(code).toBe(0)
      expect(stdout).toBe(input)
      expect(stderr).toContain('startup-noise')
    })
  })

  it.skipIf(!existsSync(LOGIN_ZSH.file))(
    'carries the protocol through a login zsh too',
    async () => {
      await withRoot(async (root) => {
        for (const name of ['.zprofile', '.zshrc'])
          await writeFile(join(root, name), 'echo startup-noise\nread -r eaten || true\n')
        const shim = await writeClaudeShim(
          { executable: '/bin/cat', args: ['-'] },
          join(root, 'shims'),
          LOGIN_ZSH
        )
        const input = '{"protocol":"first message"}\n'
        const env = { ...process.env, HOME: root, ZDOTDIR: root, SHLVL: undefined }
        const { stdout, stderr, code } = await run(shim, [], { cwd: root, env, input })
        expect(code).toBe(0)
        expect(stdout).toBe(input)
        expect(stderr).toContain('startup-noise')
      })
    }
  )

  it('gives concurrent writers of one profile the same file, and removes week-old shims of other profiles', async () => {
    await withRoot(async (root) => {
      const shims = join(root, 'shims')
      const old = await writeClaudeShim({ executable: 'old-claude', args: ['-x'] }, shims, BASH)
      const weekAgo = new Date(Date.UTC(2020, 0, 1))
      await utimes(old, weekAgo, weekAgo)
      const recent = join(shims, 'claude-0123456789abcdef')
      const unrelated = join(shims, 'notes.txt')
      await writeFile(recent, '')
      await writeFile(unrelated, '')
      const profile = { executable: 'claude', args: ['--verbose'] }
      const written = await Promise.all(
        Array.from({ length: 8 }, () => writeClaudeShim(profile, shims, BASH))
      )
      expect(new Set(written).size).toBe(1)
      expect(new Set(await readdir(shims))).toEqual(
        new Set([written[0], recent, unrelated].map((path) => path?.slice(shims.length + 1)))
      )
    })
  })
})

it('gives the adapter the profile environment but never an API key, which would bill the API', () => {
  const { env } = chatAgentCommand('/opt/claude', '1.0.0', {
    FOO: 'bar',
    ANTHROPIC_API_KEY: 'from-profile',
    CLAUDE_CODE_EXECUTABLE: '/elsewhere'
  })
  expect(env.FOO).toBe('bar')
  expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  expect(env.CLAUDE_CODE_EXECUTABLE).toBe('/opt/claude')
})

describe.skipIf(process.platform === 'win32')('hatfieldAgentCommand', () => {
  /** A stand-in for Hatfield that prints what it was started with. */
  const ECHO = `import { readFileSync } from 'node:fs'
console.log(JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  env: process.env.FROM_PROFILE ?? null,
  stdin: readFileSync(0, 'utf8')
}))\n`

  async function started(
    root: string,
    profile: (script: string) => { executable: string; args: string[] },
    path?: string,
    acpOptions?: string[],
    shell: ShellCommand = BASH,
    // Unset as in an app opened from the desktop; a terminal sets it.
    shlvl?: string
  ): Promise<unknown> {
    const home = join(root, 'home')
    const cwd = join(root, 'project')
    const script = join(root, 'hatfield.mjs')
    await mkdir(home)
    await mkdir(cwd)
    // A login Bash reads the second, a login zsh the last two.
    for (const name of ['.bashrc', '.bash_profile', '.zprofile', '.zshrc'])
      await writeFile(join(home, name), 'echo startup-noise\ncd /\nread -r eaten || true\n')
    await writeFile(script, ECHO)
    const command = hatfieldAgentCommand(
      { ...profile(script), env: { FROM_PROFILE: 'yes' } },
      cwd,
      '1.0.0',
      shell,
      acpOptions
    )
    const { stdout, stderr, code } = await run(command.file, command.args, {
      cwd,
      env: {
        ...command.env,
        HOME: home,
        ZDOTDIR: home,
        SHLVL: shlvl,
        ...(path === undefined ? {} : { PATH: path })
      },
      input: '{"protocol":"first message"}\n'
    })
    expect(code).toBe(0)
    expect(stderr).toContain('startup-noise')
    return JSON.parse(stdout)
  }

  it('runs a wrapped profile with its arguments, then acp --temporary, with only the protocol on stdio', async () => {
    await withRoot(async (root) => {
      expect(
        await started(root, (script) => ({
          executable: process.execPath,
          args: [script, "it's wrapped"]
        }))
      ).toEqual({
        args: ["it's wrapped", 'acp', '--temporary'],
        cwd: join(root, 'project'),
        env: 'yes',
        stdin: '{"protocol":"first message"}\n'
      })
    })
  })

  it.each([undefined, '1'])(
    'carries the protocol through a login Bash too, SHLVL %s',
    async (shlvl) => {
      await withRoot(async (root) => {
        expect(
          await started(
            root,
            (script) => ({ executable: process.execPath, args: [script] }),
            undefined,
            undefined,
            LOGIN_BASH,
            shlvl
          )
        ).toMatchObject({
          args: ['acp', '--temporary'],
          stdin: '{"protocol":"first message"}\n'
        })
      })
    }
  )

  it.skipIf(!existsSync(LOGIN_ZSH.file))(
    'carries the protocol through a login zsh too',
    async () => {
      await withRoot(async (root) => {
        expect(
          await started(
            root,
            (script) => ({ executable: process.execPath, args: [script] }),
            undefined,
            undefined,
            LOGIN_ZSH
          )
        ).toMatchObject({
          args: ['acp', '--temporary'],
          stdin: '{"protocol":"first message"}\n'
        })
      })
    }
  )

  it('runs a plain profile found on the shell PATH with acp --temporary', async () => {
    await withRoot(async (root) => {
      const bin = join(root, 'bin')
      await mkdir(bin)
      await writeFile(
        join(bin, 'my-hatfield'),
        `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'hatfield.mjs')}' "$@"\n`,
        { mode: 0o700 }
      )
      const path = `${bin}:${process.env.PATH ?? ''}`
      expect(
        await started(root, () => ({ executable: 'my-hatfield', args: [] }), path)
      ).toMatchObject({
        args: ['acp', '--temporary']
      })
    })
  })

  it("adds a one-turn agent's options after acp --temporary", async () => {
    await withRoot(async (root) => {
      expect(
        await started(
          root,
          (script) => ({ executable: process.execPath, args: [script] }),
          undefined,
          ['--tools=read']
        )
      ).toMatchObject({ args: ['acp', '--temporary', '--tools=read'] })
    })
  })
})

describe.skipIf(process.platform === 'win32')('an agent started without gh’s credentials', () => {
  /** Prints the gh credentials it got, by name. */
  const PRINT = `console.log(JSON.stringify({ program: process.argv0, args: process.argv.slice(2), cwd: process.cwd(), env: ${JSON.stringify(GITHUB_AUTH_ENV)}.filter((name) => name in process.env) }))\n`

  async function prepared(root: string): Promise<{ home: string; cwd: string; script: string }> {
    const home = join(root, 'home')
    const cwd = join(root, 'brief')
    const script = join(root, 'agent.mjs')
    await mkdir(home)
    await mkdir(cwd)
    // Made-up values: what matters is that no variable of these names reaches the agent.
    await writeFile(
      join(home, '.bashrc'),
      'export GH_TOKEN=from-startup\nexport GITHUB_TOKEN=from-startup\n'
    )
    await writeFile(script, PRINT)
    return { home, cwd, script }
  }

  it('reaches a Hatfield brief from none of the app, the profile or a startup file, even readonly or re-exported on cd', async () => {
    await withRoot(async (root) => {
      const { home, cwd, script } = await prepared(root)
      // Made-up markers. A readonly variable can't be unset; a cd that exports again runs after
      // any unset made before it.
      await writeFile(
        join(home, '.bashrc'),
        [
          'export GH_TOKEN=marker',
          'readonly GH_TOKEN',
          'cd() { builtin cd "$@" && export GITHUB_TOKEN=marker; }',
          ''
        ].join('\n')
      )
      const command = await briefAgentCommand(
        'hatfield',
        {
          executable: process.execPath,
          args: [script, '--profile-flag'],
          env: { GH_ENTERPRISE_TOKEN: 'marker' }
        },
        cwd,
        '1.0.0',
        join(root, 'user-data'),
        BASH
      )
      expect(Object.keys(command.env).filter((name) => GITHUB_AUTH_ENV.includes(name))).toEqual([])
      const { stdout, code } = await run(command.file, command.args, {
        cwd: root,
        env: { ...command.env, HOME: home, GITHUB_ENTERPRISE_TOKEN: 'marker' },
        input: ''
      })
      expect(code).toBe(0)
      expect(JSON.parse(stdout)).toEqual({
        program: process.execPath,
        args: ['--profile-flag', 'acp', '--temporary', '--tools=none'],
        cwd,
        env: []
      })
    })
  })

  it('runs a profile executable whose path has "=" as that program, with its arguments, folder and no credentials', async () => {
    await withRoot(async (root) => {
      const { home, cwd, script } = await prepared(root)
      // A harmless name env would read as an assignment: a link to the Node running the tests.
      const program = join(root, 'node=wrapper')
      await symlink(process.execPath, program)
      const command = await briefAgentCommand(
        'hatfield',
        { executable: program, args: [script, '--profile-flag'], env: {} },
        cwd,
        '1.0.0',
        join(root, 'user-data'),
        BASH
      )
      const hatfield = await run(command.file, command.args, {
        cwd: root,
        env: { ...command.env, HOME: home, GH_TOKEN: 'marker' },
        input: ''
      })
      expect(hatfield.code).toBe(0)
      expect(JSON.parse(hatfield.stdout)).toEqual({
        program,
        args: ['--profile-flag', 'acp', '--temporary', '--tools=none'],
        cwd,
        env: []
      })
      const shim = await writeClaudeShim(
        { executable: program, args: [script] },
        join(root, 'shims'),
        BASH,
        GITHUB_AUTH_ENV
      )
      const claude = await run(shim, ['--from-adapter'], {
        cwd,
        env: { ...process.env, HOME: home, GITHUB_TOKEN: 'marker' },
        input: ''
      })
      expect(claude.code).toBe(0)
      expect(JSON.parse(claude.stdout)).toEqual({
        program,
        args: ['--from-adapter'],
        cwd,
        env: []
      })
    })
  })

  it('reaches a Claude Code brief from none of the app or the profile', async () => {
    await withRoot(async (root) => {
      const { cwd } = await prepared(root)
      const { env } = await briefAgentCommand(
        'claude',
        { executable: process.execPath, args: [], env: { GITHUB_TOKEN: 'marker' } },
        cwd,
        '1.0.0',
        join(root, 'user-data')
      )
      expect(Object.keys(env).filter((name) => GITHUB_AUTH_ENV.includes(name))).toEqual([])
      expect(env['CLAUDE_CODE_EXECUTABLE']).toBe(process.execPath)
    })
  })

  it('gets none from the app, the Claude profile or a startup file', async () => {
    await withRoot(async (root) => {
      const { home, cwd, script } = await prepared(root)
      const shim = await writeClaudeShim(
        { executable: process.execPath, args: [script] },
        join(root, 'shims'),
        BASH,
        GITHUB_AUTH_ENV
      )
      const { stdout, code } = await run(shim, [], {
        cwd,
        env: { ...process.env, HOME: home, GH_TOKEN: 'from-app' },
        input: ''
      })
      expect(code).toBe(0)
      expect(JSON.parse(stdout)).toEqual({ program: process.execPath, args: [], cwd, env: [] })
      const { env } = chatAgentCommand(
        '/opt/claude',
        '1.0.0',
        { GITHUB_TOKEN: 'from-profile' },
        GITHUB_AUTH_ENV
      )
      expect(Object.keys(env).filter((name) => GITHUB_AUTH_ENV.includes(name))).toEqual([])
    })
  })
})
