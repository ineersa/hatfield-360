import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '../../shared/settings-api'
import { checkSettingValue, parseSettings, windowSettings, withSetting } from './settings-document'

const lastGood: Settings = {
  ...DEFAULT_SETTINGS,
  'app.fontSize': 16,
  'editor.fontFamily': 'Fira Code',
  'workbench.iconTheme': 'lucide'
}

const refused = (profile: unknown) => () => checkSettingValue('agents.claude', profile)

describe('parseSettings', () => {
  it('uses defaults for an empty file and for keys the file leaves out', () => {
    expect(parseSettings('', lastGood)).toEqual({
      values: DEFAULT_SETTINGS,
      customized: [],
      editable: true,
      problems: [],
      unusableProfiles: []
    })
    expect(parseSettings('{ "app.fontSize": 15 }', lastGood)).toEqual({
      values: { ...DEFAULT_SETTINGS, 'app.fontSize': 15 },
      customized: ['app.fontSize'],
      editable: true,
      problems: [],
      unusableProfiles: []
    })
  })

  it('leaves a retired setting alone instead of calling it unknown', () => {
    expect(parseSettings('{ "editor.changeMarkers": "off" }', lastGood)).toEqual({
      values: DEFAULT_SETTINGS,
      customized: [],
      editable: true,
      problems: [],
      unusableProfiles: []
    })
  })

  it('reads every setting, with comments and trailing commas', () => {
    const text = `{
      // Like VS Code
      "app.fontFamily": " Noto Sans ",
      "app.fontSize": 12.5,
      "terminal.fontFamily": "'Iosevka Term', monospace",
      "terminal.fontSize": 14,
      "terminal.lineHeight": 1.5,
      "terminal.gpuAcceleration": false,
      "editor.fontFamily": "Fira Code",
      "editor.fontSize": 15,
      "editor.lineHeight": 1.4,
      "workbench.iconTheme": "lucide",
      "workbench.colorTheme": "islands-catppuccin-mocha",
      "editor.colorTheme": "catppuccin-mocha-no-italics",
      "terminal.colorTheme": "catppuccin-mocha",
    }`
    expect(parseSettings(text, DEFAULT_SETTINGS)).toEqual({
      values: {
        ...DEFAULT_SETTINGS,
        'app.fontFamily': 'Noto Sans',
        'app.fontSize': 12.5,
        'terminal.fontFamily': "'Iosevka Term', monospace",
        'terminal.fontSize': 14,
        'terminal.lineHeight': 1.5,
        'terminal.gpuAcceleration': false,
        'editor.fontFamily': 'Fira Code',
        'editor.fontSize': 15,
        'editor.lineHeight': 1.4,
        'workbench.iconTheme': 'lucide',
        'workbench.colorTheme': 'islands-catppuccin-mocha',
        'editor.colorTheme': 'catppuccin-mocha-no-italics',
        'terminal.colorTheme': 'catppuccin-mocha'
      },
      customized: [
        'app.fontFamily',
        'app.fontSize',
        'terminal.fontFamily',
        'terminal.fontSize',
        'terminal.lineHeight',
        'terminal.gpuAcceleration',
        'editor.fontFamily',
        'editor.fontSize',
        'editor.lineHeight',
        'workbench.iconTheme',
        'workbench.colorTheme',
        'editor.colorTheme',
        'terminal.colorTheme'
      ],
      editable: true,
      problems: [],
      unusableProfiles: []
    })
  })

  it('reads the old "light" editor and terminal theme ids as "islands-light"', () => {
    const parsed = parseSettings(
      '{ "editor.colorTheme": "light", "terminal.colorTheme": "light" }',
      DEFAULT_SETTINGS
    )
    expect(parsed.values['editor.colorTheme']).toBe('islands-light')
    expect(parsed.values['terminal.colorTheme']).toBe('islands-light')
    expect(parsed.problems).toEqual([])
  })

  it('reads a launch profile from JSON with comments and trailing commas', () => {
    const text = `{
      // Keep launches wrapped by the sandbox.
      "agents.hatfield": { "executable": "  hatfield-safe  ", "args": ["--label", " local dev "], },
    }`
    const parsed = parseSettings(text, lastGood)
    expect(parsed.values['agents.hatfield']).toEqual({
      executable: 'hatfield-safe',
      args: ['--label', ' local dev '],
      env: {}
    })
    expect(parsed.problems).toEqual([])
  })

  it('accepts program names, paths with spaces, arguments and environment variables', () => {
    for (const profile of [
      { executable: '/usr/local/bin/claude', args: [] },
      { executable: '/Applications/Some App/claude', args: [] },
      { executable: '~/bin/hatfield', args: [] },
      { executable: 'php', args: ['~/bin/hatfield.phar'] },
      { executable: 'caffeinate', args: ['-i', 'claude'], env: { FOO: 'bar', _X1: '' } }
    ]) {
      expect(checkSettingValue('agents.claude', profile)).toEqual({ env: {}, ...profile })
    }
  })

  it('leaves a model or reasoning option out of a profile and reports it, keeping the program and the rest', () => {
    for (const [args, kept, option] of [
      [['--model', 'haiku', '--verbose'], ['--verbose'], '--model'],
      [['--verbose', '--model=llama_cpp/flash'], ['--verbose'], '--model'],
      [['--effort', 'low'], [], '--effort'],
      [['--reasoning=high', '--label', 'x'], ['--label', 'x'], '--reasoning']
    ] as const) {
      const text = JSON.stringify({
        'agents.hatfield': { executable: 'hatfield-safe', args, env: { FOO: 'bar' } }
      })
      const parsed = parseSettings(text, lastGood)
      expect(parsed.values['agents.hatfield']).toEqual({
        executable: 'hatfield-safe',
        args: kept,
        env: { FOO: 'bar' }
      })
      expect(parsed.problems).toEqual([
        `"agents.hatfield" arguments must not contain ${option}: it would replace each resumed conversation's own choice, so it is left out. Choose it in the agent itself.`
      ])
    }
    const profile = {
      executable: 'claude',
      args: ['--model-dir', 'x', '--append-system-prompt', 'a --model b']
    }
    expect(checkSettingValue('agents.claude', profile)).toEqual({ env: {}, ...profile })
  })

  it('marks a profile the file sets but that cannot be used, and not one it leaves out or sets well', () => {
    const text = JSON.stringify({
      'agents.hatfield': { executable: 'pi-bwrap hatfield', args: [] },
      'agents.claude': { executable: 'claude', args: ['--model', 'haiku'] }
    })
    expect(parseSettings(text, lastGood).unusableProfiles).toEqual(['agents.hatfield'])
    expect(parseSettings('{ "app.fontSize": 15 }', lastGood).unusableProfiles).toEqual([])
  })

  it('refuses a whole command line or an assignment in the executable, and reserved or bad variables', () => {
    expect(refused({ executable: 'caffeinate -i claude', args: [] })).toThrow(
      '"agents.claude" executable must be one program: put caffeinate here and ["-i","claude"] in Arguments.'
    )
    expect(refused({ executable: 'php ~/bin/hatfield.phar', args: [] })).toThrow(
      'put php here and ["~/bin/hatfield.phar"] in Arguments'
    )
    expect(refused({ executable: 'FOO=bar claude', args: [] })).toThrow(
      'must be a program, not a variable assignment: put FOO in Environment'
    )
    expect(refused({ executable: 'claude', args: [], env: { 'NOT-A-NAME': 'x' } })).toThrow(
      '"NOT-A-NAME" is not an environment variable name'
    )
    expect(refused({ executable: 'claude', args: [], env: { H360_STATUS_TOKEN: 'x' } })).toThrow(
      '"H360_STATUS_TOKEN" is set by Hatfield 360 itself'
    )
    expect(refused({ executable: 'claude', args: [], env: { FOO: 'two\nlines' } })).toThrow(
      'env "FOO" must be text on one line'
    )
    expect(refused({ executable: 'claude', args: [], env: { DEBUG: 1 } })).toThrow(
      'env "DEBUG" must be a string'
    )
    expect(refused({ executable: 'claude', args: [], env: ['FOO=bar'] })).toThrow(
      'an env object of strings'
    )
  })

  it('keeps the last good settings when the file is not valid JSON or not an object', () => {
    expect(parseSettings('{\n  "app.fontSize": 15\n  "editor.fontSize": 14\n}', lastGood)).toEqual({
      values: lastGood,
      customized: [],
      editable: false,
      problems: [
        'settings.json is not valid JSON (line 3: comma expected); keeping the previous settings.'
      ],
      unusableProfiles: ['agents.hatfield', 'agents.claude', 'agents.agy']
    })
    expect(parseSettings('[1, 2]', lastGood)).toEqual({
      values: lastGood,
      customized: [],
      editable: false,
      problems: ['settings.json must be a JSON object; keeping the previous settings.'],
      unusableProfiles: ['agents.hatfield', 'agents.claude', 'agents.agy']
    })
  })

  it('reads the PHP server, and a value naming no server keeps the one in force instead of switching', () => {
    const phpactor = parseSettings('{ "languageServers.php.server": "phpactor" }', DEFAULT_SETTINGS)
    expect(phpactor.values['languageServers.php.server']).toBe('phpactor')
    expect(phpactor.problems).toEqual([])
    const typo = parseSettings('{ "languageServers.php.server": "phpactr" }', phpactor.values)
    expect(typo.values['languageServers.php.server']).toBe('phpactor')
    expect(typo.problems).toEqual([
      '"languageServers.php.server" must be one of "intelephense", "phpactor".'
    ])
    expect(() => checkSettingValue('languageServers.php.server', 'php-language-server')).toThrow(
      '"languageServers.php.server" must be one of "intelephense", "phpactor".'
    )
  })

  it('turns a harness and memory search off for false and for any value that is not a boolean, which it reports', () => {
    const text = JSON.stringify({
      'agents.hatfield.enabled': false,
      'agents.agy.enabled': 'no',
      'memory.enabled': false
    })
    const parsed = parseSettings(text, DEFAULT_SETTINGS)
    expect(parsed.values['agents.hatfield.enabled']).toBe(false)
    expect(parsed.values['agents.claude.enabled']).toBe(true)
    expect(parsed.values['agents.agy.enabled']).toBe(false)
    expect(parsed.values['memory.enabled']).toBe(false)
    expect(parsed.problems).toEqual([
      '"agents.agy.enabled" must be true or false; it is off until fixed.'
    ])
  })

  it('clamps font sizes and line heights and keeps the last good value for wrong values, naming each problem', () => {
    const text = JSON.stringify({
      'app.fontSize': 'big',
      'terminal.fontSize': 4,
      'editor.fontSize': 40,
      'editor.lineHeight': 0.5,
      'terminal.lineHeight': '1.5',
      'editor.fontFamily': '',
      'app.fontFamily': 'Inter; color: red',
      'workbench.iconTheme': 'material',
      'terminal.gpuAcceleration': 'off',
      'workbench.colorTheme': 'Islands Dark',
      'app.fontsize': 15
    })
    expect(parseSettings(text, lastGood)).toEqual({
      values: {
        ...DEFAULT_SETTINGS,
        'app.fontSize': 16,
        'terminal.fontSize': 8,
        'editor.fontSize': 32,
        'editor.lineHeight': 1,
        'editor.fontFamily': 'Fira Code',
        'workbench.iconTheme': 'lucide'
      },
      customized: [
        'app.fontSize',
        'terminal.fontSize',
        'editor.fontSize',
        'editor.lineHeight',
        'terminal.lineHeight',
        'editor.fontFamily',
        'app.fontFamily',
        'workbench.iconTheme',
        'terminal.gpuAcceleration',
        'workbench.colorTheme'
      ],
      editable: true,
      problems: [
        '"app.fontSize" must be a number.',
        '"terminal.fontSize" must be between 8 and 32; using 8.',
        '"editor.fontSize" must be between 8 and 32; using 32.',
        '"editor.lineHeight" must be between 1 and 2; using 1.',
        '"terminal.lineHeight" must be a number.',
        '"editor.fontFamily" must be a font name.',
        '"app.fontFamily" must not contain ; { or }.',
        '"workbench.iconTheme" must be one of "catppuccin", "lucide".',
        '"terminal.gpuAcceleration" must be true or false.',
        '"workbench.colorTheme" must be one of "high-contrast", "islands-catppuccin-frappe", "islands-catppuccin-latte", "islands-catppuccin-macchiato", "islands-catppuccin-mocha", "islands-darcula", "islands-dark", "islands-light".',
        'Unknown setting "app.fontsize".'
      ],
      unusableProfiles: []
    })
  })

  it('accepts a Librarian endpoint and token variable, and rejects credentials, queries and non-HTTP URLs', () => {
    const good = parseSettings(
      `{
        "memory.librarianUrl": " https://librarian.internal:8093/_mcp ",
        "memory.librarianTokenVariable": "LIBRARIAN_TOKEN",
        "memory.librarianTimeoutSeconds": 10
      }`,
      DEFAULT_SETTINGS
    )
    expect(good.problems).toEqual([])
    expect(good.values['memory.librarianUrl']).toBe('https://librarian.internal:8093/_mcp')
    expect(good.values['memory.librarianTokenVariable']).toBe('LIBRARIAN_TOKEN')
    expect(good.values['memory.librarianTimeoutSeconds']).toBe(10)

    const bad = parseSettings(
      `{
        "memory.librarianUrl": "http://user:secret@127.0.0.1:8093/_mcp?project=x",
        "memory.librarianTokenVariable": "env:LIBRARIAN_TOKEN",
        "memory.librarianTimeoutSeconds": 2.5
      }`,
      DEFAULT_SETTINGS
    )
    expect(bad.values['memory.librarianUrl']).toBe('http://127.0.0.1:8093/_mcp')
    expect(bad.values['memory.librarianTokenVariable']).toBe('')
    expect(bad.values['memory.librarianTimeoutSeconds']).toBe(30)
    expect(bad.problems).toEqual([
      '"memory.librarianUrl" must be an absolute http(s) URL without credentials, query or fragment.',
      '"memory.librarianTokenVariable" must be an environment variable name, such as "LIBRARIAN_TOKEN", or empty.',
      '"memory.librarianTimeoutSeconds" must be a whole number of seconds.'
    ])
    expect(
      parseSettings('{ "memory.librarianUrl": "ftp://host/_mcp" }', DEFAULT_SETTINGS).problems
    ).toHaveLength(1)
  })

  it('locks page edits when a key is set twice, using the last value like JSON does', () => {
    expect(
      parseSettings('{ "app.fontSize": 16, "editor.fontSize": 15, "app.fontSize": 20 }', lastGood)
    ).toEqual({
      values: { ...DEFAULT_SETTINGS, 'app.fontSize': 20, 'editor.fontSize': 15 },
      customized: ['app.fontSize', 'editor.fontSize'],
      editable: false,
      problems: ['"app.fontSize" is set more than once; the last one is used. Remove the others.'],
      unusableProfiles: []
    })
  })
})

describe('a chat model or effort shaped like a credential', () => {
  // Made up, in shapes the credential filter knows.
  const unsafe = {
    'chat.model': `ghp_${'A'.repeat(36)}`,
    'chat.effort': `sk-${'b'.repeat(24)}`,
    'chat.hatfield.model': `acme/ghp_${'C'.repeat(36)}`,
    'chat.hatfield.effort': `api_key:${'d'.repeat(24)}`
  } as const
  const keys = ['chat.model', 'chat.effort', 'chat.hatfield.model', 'chat.hatfield.effort'] as const

  it('is kept as the file has it, and masked for windows', () => {
    const { values } = parseSettings(JSON.stringify(unsafe), DEFAULT_SETTINGS)
    expect(values).toEqual({ ...DEFAULT_SETTINGS, ...unsafe })
    expect(windowSettings(values)).toEqual({
      ...DEFAULT_SETTINGS,
      'chat.model': '(hidden)',
      'chat.effort': '(hidden)',
      'chat.hatfield.model': '(hidden)',
      'chat.hatfield.effort': '(hidden)'
    })
    expect(values).toMatchObject(unsafe)
    const ordinary: Settings = { ...DEFAULT_SETTINGS, 'chat.hatfield.model': 'zai/glm-5.3-flash' }
    expect(windowSettings(ordinary)).toEqual(ordinary)
  })

  it('is not saved, nor is its mask', () => {
    for (const key of keys) {
      expect(() => checkSettingValue(key, unsafe[key])).toThrow(
        new Error(`"${key}" looks like a credential, so it wasn't saved.`)
      )
      expect(() => checkSettingValue(key, '(hidden)')).toThrow('must be a model or effort id')
    }
    expect(checkSettingValue('chat.model', 'claude-opus-5-5[1m]')).toBe('claude-opus-5-5[1m]')
  })
})

describe('withSetting', () => {
  const file = `{
  // My fonts
  "app.fontFamily": "Noto Sans",
  "app.fontSize": 16,
}
`

  it('removes a saved profile when independently entered values match the default', () => {
    const custom = '{ "agents.hatfield": { "executable": "hatfield-safe", "args": [] } }'
    const updated = withSetting(custom, 'agents.hatfield', {
      executable: 'hatfield',
      args: [],
      env: {}
    })
    expect(updated).not.toContain('agents.hatfield')
  })

  it('writes an environment only when the profile sets one', () => {
    const plain = withSetting('{}', 'agents.claude', { executable: 'claude-x', args: [], env: {} })
    expect(plain).not.toContain('"env"')
    const withEnv = withSetting('{}', 'agents.claude', {
      executable: 'claude',
      args: [],
      env: { FOO: 'bar' }
    })
    expect(parseSettings(withEnv, lastGood).values['agents.claude']).toEqual({
      executable: 'claude',
      args: [],
      env: { FOO: 'bar' }
    })
  })

  it('keeps literal arguments, in order, when saving the default executable', () => {
    const updated = withSetting('{}', 'agents.claude', {
      executable: 'claude',
      args: ['--flag', ' literal '],
      env: {}
    })
    expect(updated).toContain('"agents.claude"')
    expect(parseSettings(updated, lastGood).values['agents.claude']).toEqual({
      executable: 'claude',
      args: ['--flag', ' literal '],
      env: {}
    })
  })

  it('changes one setting and keeps comments and the other settings', () => {
    expect(withSetting(file, 'app.fontSize', 18)).toBe(`{
  // My fonts
  "app.fontFamily": "Noto Sans",
  "app.fontSize": 18,
}
`)
    expect(withSetting(file, 'workbench.iconTheme', 'lucide')).toBe(`{
  // My fonts
  "app.fontFamily": "Noto Sans",
  "app.fontSize": 16,
  "workbench.iconTheme": "lucide",
}
`)
  })

  it('removes a setting that is reset or set back to its default', () => {
    const expected = `{
  // My fonts
  "app.fontFamily": "Noto Sans",
}
`
    expect(withSetting(file, 'app.fontSize', null)).toBe(expected)
    expect(withSetting(file, 'app.fontSize', DEFAULT_SETTINGS['app.fontSize'])).toBe(expected)
  })

  it('starts an empty file as a JSON object', () => {
    expect(withSetting('', 'editor.fontSize', 15)).toBe('{\n  "editor.fontSize": 15\n}\n')
  })
})
