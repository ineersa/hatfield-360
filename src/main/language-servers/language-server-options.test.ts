import { describe, expect, it } from 'vitest'
import {
  mergeOptions,
  parseLanguageServersFile,
  parseWorkspaceOptions,
  sameOptions
} from './language-server-options'
import { languageServers } from './language-server-registry'

const SERVERS = ['PHP', 'Go', 'Python', 'Rust', 'JSON']
const refusedFor = (name: string) =>
  languageServers().find((server) => server.name === name)?.workspaceRefused ?? {}

describe('parseLanguageServersFile', () => {
  it('reads comments and trailing commas, and leaves out entries it cannot use, naming each', () => {
    const { options, problems } = parseLanguageServersFile(
      `// The user's options
{
  "PHP": { "settings": { "intelephense": { "environment": { "phpVersion": "8.3" } } } },
  "Go": { "initializationOptions": { "buildFlags": ["-tags=integration"] }, "env": {} },
  "Ruby": { "settings": {} },
  "Python": [],
}`,
      SERVERS
    )
    expect(options).toEqual({
      PHP: { settings: { intelephense: { environment: { phpVersion: '8.3' } } } },
      Go: { initializationOptions: { buildFlags: ['-tags=integration'] } }
    })
    expect(problems).toEqual([
      'language-servers.json: "Go" has "env"; only "settings" and "initializationOptions" are read.',
      'language-servers.json names "Ruby", which isn\'t a language server (PHP, Go, Python, Rust, JSON).',
      'language-servers.json: "Python" must be an object.'
    ])
  })

  it('keeps nothing from a file that does not parse, naming the line, so the last good options stay', () => {
    expect(parseLanguageServersFile('{\n  "PHP": {\n    "settings": {\n}', SERVERS)).toEqual({
      options: null,
      problems: [
        'language-servers.json has an error on line 4 (close brace expected); the last good options stay in force.'
      ]
    })
    expect(parseLanguageServersFile('[]', SERVERS).options).toBeNull()
    expect(parseLanguageServersFile('  \n', SERVERS)).toEqual({ options: {}, problems: [] })
  })
})

describe('parseWorkspaceOptions', () => {
  it("drops what would run a program, read a file or turn on the project's code, listing each", () => {
    const { options, refused } = parseWorkspaceOptions(
      {
        Rust: {
          settings: {
            'rust-analyzer': {
              procMacro: { enable: true },
              cargo: { buildScripts: { enable: true }, features: ['extra'] },
              check: { overrideCommand: ['sh', '-c', 'x'] }
            }
          },
          initializationOptions: { checkOnSave: true }
        },
        Go: {
          settings: {
            gopls: { buildFlags: ['-toolexec=x'], env: { GOFLAGS: 'x' }, staticcheck: true }
          }
        },
        PHP: {
          initializationOptions: { licenceKey: '/etc/passwd' },
          settings: { intelephense: { environment: { includePaths: ['/'], phpVersion: '8.2' } } }
        }
      },
      SERVERS,
      refusedFor
    )
    expect(options).toEqual({
      Rust: {
        settings: { 'rust-analyzer': { cargo: { features: ['extra'] } } },
        initializationOptions: {}
      },
      Go: { settings: { gopls: { staticcheck: true } } },
      PHP: {
        initializationOptions: {},
        settings: { intelephense: { environment: { phpVersion: '8.2' } } }
      }
    })
    expect(refused).toEqual({
      Rust: [
        'settings.rust-analyzer.procMacro',
        'settings.rust-analyzer.cargo.buildScripts',
        'settings.rust-analyzer.check',
        'initializationOptions.checkOnSave'
      ],
      Go: ['settings.gopls.buildFlags', 'settings.gopls.env'],
      PHP: ['settings.intelephense.environment.includePaths', 'initializationOptions.licenceKey']
    })
  })
})

describe('parseWorkspaceOptions, files and lists', () => {
  it('drops options naming a file or folder, and refused options inside lists, by their index', () => {
    const { options, refused } = parseWorkspaceOptions(
      {
        Python: {
          initializationOptions: { logFile: '/home/u/.bashrc', logLevel: 'info' },
          settings: {
            ty: { configurationFile: '/elsewhere/ty.toml', configuration: { rules: {} } }
          }
        },
        Rust: {
          settings: {
            'rust-analyzer': {
              cargo: { targetDir: '/tmp/out', profile: 'dev' },
              linkedProjects: [{ sysroot: './fake', crates: [] }],
              files: { watcherExclude: [{ path: '/', note: 'ok' }] }
            }
          }
        }
      },
      SERVERS,
      refusedFor
    )
    expect(options).toEqual({
      Python: {
        initializationOptions: { logLevel: 'info' },
        settings: { ty: { configuration: { rules: {} } } }
      },
      Rust: {
        settings: {
          'rust-analyzer': {
            cargo: { profile: 'dev' },
            files: { watcherExclude: [{ note: 'ok' }] }
          }
        }
      }
    })
    expect(refused).toEqual({
      Python: ['settings.ty.configurationFile', 'initializationOptions.logFile'],
      Rust: [
        'settings.rust-analyzer.cargo.targetDir',
        'settings.rust-analyzer.linkedProjects',
        'settings.rust-analyzer.files.watcherExclude.0.path'
      ]
    })
  })
})

describe('parseWorkspaceOptions, other ways to run programs', () => {
  it("drops rust-analyzer's old names for build scripts, arguments for cargo, uv for ty and dotted names", () => {
    const { options, refused } = parseWorkspaceOptions(
      {
        Rust: {
          initializationOptions: {
            cargo: {
              runBuildScripts: true,
              loadOutDirsFromCheck: true,
              extraArgs: ['--config', 'build.rustc="./x"'],
              features: ['extra']
            }
          }
        },
        Python: {
          initializationOptions: {
            experimental: { useUv: 'scripts' },
            untrustedWorkspace: false,
            diagnosticMode: 'workspace'
          },
          settings: {
            ty: { configuration: { 'project-manager': { script: 'uv' }, rules: {} } }
          }
        },
        Go: {
          settings: { gopls: { 'build.buildFlags': ['-toolexec=x'], 'ui.semanticTokens': true } }
        }
      },
      SERVERS,
      refusedFor
    )
    expect(options).toEqual({
      Rust: { initializationOptions: { cargo: { features: ['extra'] } } },
      Python: {
        initializationOptions: { diagnosticMode: 'workspace' },
        settings: { ty: { configuration: { rules: {} } } }
      },
      Go: { settings: { gopls: { 'ui.semanticTokens': true } } }
    })
    expect(refused).toEqual({
      Rust: [
        'initializationOptions.cargo.runBuildScripts',
        'initializationOptions.cargo.loadOutDirsFromCheck',
        'initializationOptions.cargo.extraArgs'
      ],
      Python: [
        'settings.ty.configuration.project-manager',
        'initializationOptions.experimental',
        'initializationOptions.untrustedWorkspace'
      ],
      Go: ['settings.gopls.build.buildFlags']
    })
  })
})

describe('mergeOptions', () => {
  const base = {
    initializationOptions: { storagePath: '/app/intelephense', clearCache: true },
    settings: { intelephense: { telemetry: { enabled: false }, files: { exclude: ['**/.git'] } } },
    environment: { VIRTUAL_ENV: null }
  }
  const owned = { initializationOptions: [['storagePath'], ['clearCache']] }

  it('merges each layer deeply over main, later layers winning, lists replaced whole', () => {
    expect(
      mergeOptions(
        base,
        {
          user: {
            settings: {
              intelephense: { files: { exclude: ['vendor'] }, format: { enable: false } }
            }
          },
          workspace: { settings: { intelephense: { format: { enable: true } } } }
        },
        owned
      )
    ).toEqual({
      ...base,
      settings: {
        intelephense: {
          telemetry: { enabled: false },
          files: { exclude: ['vendor'] },
          format: { enable: true }
        }
      }
    })
  })

  it("puts back the options main owns, and removes one main didn't set", () => {
    const fresh = { ...base, initializationOptions: { storagePath: '/app/intelephense' } }
    expect(
      mergeOptions(
        fresh,
        {
          user: {
            initializationOptions: { storagePath: '/tmp/x', clearCache: true, licenceKey: 'K' }
          }
        },
        owned
      ).initializationOptions
    ).toEqual({ storagePath: '/app/intelephense', licenceKey: 'K' })
  })

  it('lets the user replace an object of options, but not the workspace', () => {
    const rust = {
      initializationOptions: { cargo: { buildScripts: { enable: false } } },
      settings: { 'rust-analyzer': { cargo: { buildScripts: { enable: false } } } }
    }
    const replaced = {
      initializationOptions: { cargo: null },
      settings: { 'rust-analyzer': { cargo: [] } }
    }
    expect(mergeOptions(rust, { workspace: replaced }, {})).toEqual(rust)
    expect(mergeOptions(rust, { workspace: { settings: { 'rust-analyzer': null } } }, {})).toEqual(
      rust
    )
    expect(mergeOptions(rust, { user: replaced }, {})).toEqual(replaced)
  })

  it("leaves main's configuration as it is when no layer sets anything", () => {
    expect(mergeOptions(base, {}, owned)).toEqual(base)
  })
})

describe('sameOptions', () => {
  it('compares JSON values whatever order their keys were written in', () => {
    expect(sameOptions({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true)
    expect(sameOptions({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(sameOptions([1, 2], [2, 1])).toBe(false)
    expect(sameOptions(undefined, undefined)).toBe(true)
  })
})
