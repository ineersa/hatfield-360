import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findHatfieldSession,
  hatfieldScopeAliases,
  hatfieldCatalogCommand,
  isMissingHatfieldCatalog,
  listHatfieldCatalog,
  parseHatfieldCatalog
} from './hatfield-catalog'
import { conversationKey, matchingConversationKeys } from '../../shared/recent-conversation'
import type { AgentProfile } from '../../shared/agent-api'

const now = Date.parse('2026-11-26T00:00:00Z')

const response = {
  version: 1,
  scope: { cwd: '/projects/app' },
  sessions: [
    {
      sessionId: '7',
      displayTitle: 'Existing conversation',
      cwd: '/projects/app/nested',
      updatedAt: '2026-11-25T12:00:00Z'
    },
    {
      sessionId: '8',
      displayTitle: 'Old conversation',
      cwd: '/projects/app',
      updatedAt: '2026-11-01T00:00:00Z'
    }
  ],
  nextOffset: 2
}

describe('Hatfield catalog response', () => {
  it('treats only the missing session table as an empty catalog', () => {
    expect(
      isMissingHatfieldCatalog(
        Object.assign(new Error('Command failed'), {
          stderr: 'SQLSTATE[HY000]: General error: 1 no such table: hatfield_session'
        })
      )
    ).toBe(true)
    expect(
      isMissingHatfieldCatalog(
        Object.assign(new Error('Command failed'), {
          stderr: 'SQLSTATE[HY000]: General error: 1 no such table: other_table'
        })
      )
    ).toBe(false)
    expect(
      isMissingHatfieldCatalog(
        Object.assign(new Error('Command failed'), {
          stderr: 'SQLSTATE[HY000]: database is locked'
        })
      )
    ).toBe(false)
    expect(isMissingHatfieldCatalog(new Error('spawn hatfield ENOENT'))).toBe(false)
  })

  it('keeps resume scope distinct from recorded cwd and expires old sessions', () => {
    const result = parseHatfieldCatalog(response, '/projects/app', now)
    expect(result).toEqual({
      sessions: [
        {
          provider: 'hatfield',
          providerSessionId: '7',
          title: 'Existing conversation',
          cwd: '/projects/app/nested',
          resumeCwd: '/projects/app',
          project: '/projects/app',
          branch: null,
          lastModified: 1795608000000
        }
      ],
      nextOffset: 2
    })
    const entry = result.sessions[0]
    if (!entry) throw new Error('Missing catalog entry')
    expect(conversationKey(entry)).toBe('["hatfield","7","/projects/app"]')
    expect(conversationKey({ ...entry, resumeCwd: '/projects/other' })).toBe(
      '["hatfield","7","/projects/other"]'
    )
  })

  it('rejects unsupported schema and malformed provider metadata', () => {
    expect(() => parseHatfieldCatalog({ ...response, version: 2 }, '/projects/app', now)).toThrow(
      'Invalid session:list response.'
    )
    expect(() =>
      parseHatfieldCatalog(
        { ...response, sessions: [{ ...response.sessions[0], sessionId: '--prompt=oops' }] },
        '/projects/app',
        now
      )
    ).toThrow('Invalid session:list session.')
    expect(() =>
      parseHatfieldCatalog(
        { ...response, sessions: [{ ...response.sessions[0], updatedAt: 'not-a-date' }] },
        '/projects/app',
        now
      )
    ).toThrow('Invalid session:list activity timestamp.')
  })
})

it('appends listing arguments to the configured PHP phar prefix inside the agent shell', () => {
  expect(
    hatfieldCatalogCommand(
      { executable: 'php', args: ['/Applications/Hatfield Tools/hatfield.phar'], env: {} },
      '/projects/app',
      '2026-11-12T00:00:00.000Z',
      200,
      { file: '/bin/zsh', args: ['-l'] }
    )
  ).toEqual({
    file: '/bin/zsh',
    args: [
      '-l',
      '-ic',
      'cd -- "$1" && shift && exec -- "$@"',
      'hatfield-360',
      '/projects/app',
      'php',
      '/Applications/Hatfield Tools/hatfield.phar',
      'session:list',
      '--json',
      '--cwd',
      '/projects/app',
      '--since',
      '2026-11-12T00:00:00.000Z',
      '--limit',
      '200',
      '--offset',
      '200'
    ]
  })
})

it('matches canonical and symlinked Hatfield keys without merging distinct numeric ID scopes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hatfield-scope-'))
  try {
    const alias = join(root, 'linked')
    await symlink(root, alias)
    const canonical = await realpath(alias)
    const identity = { provider: 'hatfield', providerSessionId: '42', cwd: canonical } as const
    const keys = matchingConversationKeys(identity, new Map([[alias, canonical]]))
    expect([...keys]).toEqual([
      JSON.stringify(['hatfield', '42', canonical]),
      JSON.stringify(['hatfield', '42', alias])
    ])
    expect(keys.has(JSON.stringify(['hatfield', '42', join(root, 'other')]))).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('maps a project opened through a symlink to its real path without a Hatfield profile', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-aliases-')))
  try {
    await mkdir(join(root, 'real'))
    await symlink(join(root, 'real'), join(root, 'link'))
    const folder = (name: string) => ({
      name,
      path: join(root, name),
      kind: 'project' as const,
      missing: false,
      multiRepo: false,
      excluded: []
    })
    expect(await hatfieldScopeAliases([folder('link'), folder('real')], [])).toEqual(
      new Map([[join(root, 'link'), join(root, 'real')]])
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reports each missing catalog directory separately without starting the configured command', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hatfield-missing-'))
  try {
    const result = await listHatfieldCatalog(
      ['removed-worktree', 'moved-project'].map((name) => ({
        name,
        path: join(root, name),
        kind: 'project',
        missing: false,
        multiRepo: false,
        excluded: []
      })),
      [],
      { executable: 'php', args: ['/unused/hatfield.phar'], env: {} },
      now
    )
    expect(result.errors).toEqual([
      'Hatfield: the removed-worktree catalog folder is unavailable.',
      'Hatfield: the moved-project catalog folder is unavailable.'
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function withProject(
  run: (project: string, folders: Parameters<typeof listHatfieldCatalog>[0]) => Promise<void>
) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'hatfield-command-')))
  await mkdir(join(project, '.hatfield'))
  await writeFile(join(project, '.hatfield', 'state.sqlite'), 'store')
  try {
    await run(project, [
      {
        name: 'app',
        path: project,
        kind: 'project',
        missing: false,
        multiRepo: false,
        excluded: []
      }
    ])
  } finally {
    await rm(project, { recursive: true, force: true })
  }
}

// Bash without startup files, so the developer's own shell and its startup output don't matter.
const read = (folders: Parameters<typeof listHatfieldCatalog>[0], profile: AgentProfile) =>
  listHatfieldCatalog(folders, [], profile, undefined, { file: '/bin/bash', args: ['--norc'] })

describe('listHatfieldCatalog with a real command', () => {
  it('runs the profile with its environment and a home-relative argument', async () => {
    await withProject(async (project, folders) => {
      const script = join(project, 'session-list.mjs')
      await writeFile(
        script,
        `const cwd = process.argv[process.argv.indexOf('--cwd') + 1];
console.log(JSON.stringify({ version: 1, scope: { cwd }, nextOffset: null, sessions: [{
  sessionId: '1', cwd, updatedAt: new Date().toISOString(),
  displayTitle: process.env.PROFILE_SENTINEL + ' ' + process.argv[2]
}] }))\n`
      )
      const result = await read(folders, {
        executable: process.execPath,
        args: [script, '~/tilde'],
        env: { PROFILE_SENTINEL: 'from-profile' }
      })
      expect(result.errors).toEqual([])
      expect(result.sessions.map(({ title }) => title)).toEqual([
        `from-profile ${join(homedir(), 'tilde')}`
      ])
    })
  })

  it('asks only folders with a Hatfield store, and again only once the store changes', async () => {
    await withProject(async (project, folders) => {
      const runs = join(project, 'runs.txt')
      const script = join(project, 'counting.mjs')
      await writeFile(
        script,
        `import { appendFileSync } from 'node:fs'
const cwd = process.argv[process.argv.indexOf('--cwd') + 1]
appendFileSync(${JSON.stringify(runs)}, cwd + '\\n')
console.log(JSON.stringify({ version: 1, scope: { cwd }, nextOffset: null, sessions: [] }))\n`
      )
      const plain = join(project, 'plain')
      await mkdir(plain)
      const withPlain = [
        ...folders,
        {
          name: 'plain',
          path: plain,
          kind: 'project' as const,
          missing: false,
          multiRepo: false,
          excluded: []
        }
      ]
      const profile = { executable: process.execPath, args: [script], env: {} }
      expect((await read(withPlain, profile)).errors).toEqual([])
      expect((await read(withPlain, profile)).errors).toEqual([])
      await writeFile(join(project, '.hatfield', 'state.sqlite'), 'store with a new session')
      await read(withPlain, profile)
      expect((await readFile(runs, 'utf8')).split('\n').filter(Boolean)).toEqual([project, project])
    })
  })

  it('finds a session older than Recent lists by its exact ID, only in the folder named', async () => {
    await withProject(async (project, folders) => {
      const script = join(project, 'old-sessions.mjs')
      // Answers like session:list: --since and --query both narrow the rows.
      await writeFile(
        script,
        `const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1] }
const cwd = option('--cwd')
const rows = [['14', '2020-01-01T00:00:00Z'], ['140', '2020-01-02T00:00:00Z']]
  .filter(([id, at]) => (option('--since') ?? '') <= at && id.includes(option('--query') ?? ''))
console.log(JSON.stringify({ version: 1, scope: { cwd }, nextOffset: null, sessions: rows.map(
  ([sessionId, updatedAt]) => ({ sessionId, cwd, updatedAt, displayTitle: 'Old ' + sessionId })) }))\n`
      )
      const profile = { executable: process.execPath, args: [script], env: {} }
      const shell = { file: '/bin/bash', args: ['--norc'] }
      expect((await read(folders, profile)).sessions).toEqual([])
      expect(await findHatfieldSession(folders, [], profile, '14', project, shell)).toEqual({
        provider: 'hatfield',
        providerSessionId: '14',
        title: 'Old 14',
        cwd: project,
        resumeCwd: project,
        project,
        branch: null,
        lastModified: Date.parse('2020-01-01T00:00:00Z')
      })
      expect(await findHatfieldSession(folders, [], profile, '4', project, shell)).toBeUndefined()
      expect(
        await findHatfieldSession(folders, [], profile, '14', join(project, 'elsewhere'), shell)
      ).toBeUndefined()
    })
  })

  it('names why the command failed instead of a bare could-not-read', async () => {
    await withProject(async (project, folders) => {
      const missing = await read(folders, {
        executable: join(project, 'missing-hatfield'),
        args: [],
        env: {}
      })
      expect(missing.errors).toHaveLength(1)
      expect(missing.errors[0]).toMatch(
        /^Hatfield: could not read the hatfield-command-\w+ catalog \(the configured command could not be started, exit 12[67]: .*missing-hatfield.*\)\.$/
      )
      const noisy = join(project, 'noisy.mjs')
      await writeFile(noisy, "console.log('Welcome back!')\n")
      const notJson = await read(folders, {
        executable: process.execPath,
        args: [noisy],
        env: {}
      })
      expect(notJson.errors).toEqual([
        `Hatfield: could not read the ${basename(project)} catalog (its output is not session:list JSON; does a shell startup file print?).`
      ])
      const failing = join(project, 'failing.mjs')
      await writeFile(failing, "console.error('database is locked'); process.exit(3)\n")
      const failed = await read(folders, {
        executable: process.execPath,
        args: [failing],
        env: {}
      })
      expect(failed.errors).toEqual([
        `Hatfield: could not read the ${basename(project)} catalog (exit 3: database is locked).`
      ])
      // Hatfield dumps an uncaught exception to stdout; stderr has only the interactive shell's lines.
      const dumping = join(project, 'dumping.mjs')
      await writeFile(
        dumping,
        `console.log('InvalidArgumentException {#508')
console.log('  #message: "Invalid key for forks.extensions: \\u0022always_on\\u0022 is not supported."')
console.log('  #code: 0')
console.log('}')
process.exit(255)\n`
      )
      const dumped = await read(folders, { executable: process.execPath, args: [dumping], env: {} })
      expect(dumped.errors).toEqual([
        `Hatfield: could not read the ${basename(project)} catalog (exit 255: Invalid key for forks.extensions: "always_on" is not supported.).`
      ])
      // A shell startup line on stderr and colour codes don't hide it; a multi-line message is joined.
      const multiline = join(project, 'multiline.mjs')
      await writeFile(
        multiline,
        `console.error('direnv: loading .envrc')
console.log('\\u001b[33mRuntimeException {#12\\u001b[0m')
console.log('  \\u001b[33m#message: \\u0022\\u0022\\u0022\\u001b[0m')
console.log('    Config is invalid:')
console.log('    forks.extensions is not supported.')
console.log('    \\u0022\\u0022\\u0022')
process.exit(255)\n`
      )
      const joined = await read(folders, {
        executable: process.execPath,
        args: [multiline],
        env: {}
      })
      expect(joined.errors).toEqual([
        `Hatfield: could not read the ${basename(project)} catalog (exit 255: Config is invalid: forks.extensions is not supported.).`
      ])
      // A console error ends with the command's usage; the innermost exception's message is why.
      const usageScript = join(project, 'console.mjs')
      await writeFile(
        usageScript,
        `process.stderr.write([
  '', 'In ExceptionConverter.php line 83:', '      ',
  '  An exception occurred while executing a query: no such      ',
  '  column: draft  ', '      ', '',
  'In Connection.php line 45:', '      ',
  '  SQLSTATE[HY000]: General error: 1 no such column: draft  ', '      ', '',
  'session:list [--json] [--cwd CWD] [--limit LIMIT]', ''
].join('\\n'))
process.exit(1)\n`
      )
      const usage = await read(folders, {
        executable: process.execPath,
        args: [usageScript],
        env: {}
      })
      expect(usage.errors).toEqual([
        `Hatfield: could not read the ${basename(project)} catalog (exit 1: SQLSTATE[HY000]: General error: 1 no such column: draft).`
      ])
    })
  })
})
