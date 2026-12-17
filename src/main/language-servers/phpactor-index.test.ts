import { describe, expect, it } from 'vitest'
import { ignoreRules } from '../git/ignore-rules'
import { phpactorExclude, phpactorIndexPath } from './phpactor-index'

const DEFAULTS = [
  '/vendor/**/Tests/**/*',
  '/vendor/**/tests/**/*',
  '/vendor/composer/**/*',
  '/vendor/rector/rector/stubs-rector'
]

/** What the app adds to Phpactor's defaults. */
const added = (exclude: string[]): string[] => exclude.filter((glob) => !DEFAULTS.includes(glob))

describe('phpactorExclude', () => {
  it("keeps Phpactor's defaults and adds git's rules relative to the root, but not dependency folders", () => {
    const rules = ignoreRules(
      '/work/app',
      '/var/\n/vendor/\nnode_modules\n*.log\ncache/tmp\n/tools/phar/vendor/\n'
    )
    const exclude = phpactorExclude('/work/app', '/work/app', rules)
    expect(exclude.slice(0, DEFAULTS.length)).toEqual(DEFAULTS)
    expect(added(exclude)).toEqual([
      '/var/**/*',
      '/**/*.log',
      '/**/*.log/**/*',
      '/cache/tmp',
      '/cache/tmp/**/*'
    ])
  })

  it('places a nested .gitignore under its folder and skips one inside a dependency folder', () => {
    const exclude = phpactorExclude('/work/app', '/work/app', [
      ...ignoreRules('/work/app/src/Legacy', 'generated/\n/Fixtures/*.php\n'),
      ...ignoreRules('/work/app/vendor/acme/lib', 'build/\n'),
      ...ignoreRules('/work/elsewhere', 'var/\n')
    ])
    expect(added(exclude)).toEqual([
      '/src/Legacy/**/generated/**/*',
      '/src/Legacy/Fixtures/*.php',
      '/src/Legacy/Fixtures/*.php/**/*'
    ])
  })

  it("takes the root's own folders off a rule from above it, and leaves out one naming the root or a sibling", () => {
    const rules = ignoreRules('/work', '/app/var/\n/other/x\nbuild/\n/*/cache/\n/app\n/ap?/logs/\n')
    expect(added(phpactorExclude('/work/app', '/work/app', rules))).toEqual([
      '/var/**/*',
      '/**/build/**/*',
      '/cache/**/*',
      '/logs/**/*'
    ])
  })

  it('adds the folders the user excluded, a dependency folder too, under the root or the folder it resolves to', () => {
    const exclude = phpactorExclude(
      '/home/me/app',
      '/work/app',
      [],
      ['/home/me/app/excluded', '/work/app/vendor/acme/fixtures', '/home/me/other', '/home/me/app']
    )
    expect(added(exclude)).toEqual(['/excluded/**/*', '/vendor/acme/fixtures/**/*'])
  })

  it('names special characters as webmozart globs read them once Path::join has turned every backslash into a slash', () => {
    const rules = ignoreRules(
      '/work/app',
      'a\\*b.php\nx?y/\n[!a]bc/\n{a,b}/\n[ab]/\n[a*]z/\nc^d$/\n'
    )
    const fromRules = added(phpactorExclude('/work/app', '/work/app', rules))
    expect(fromRules).toEqual([
      // `*`, `?`, `{` and `}` stay special even in a class: any one character there instead.
      '/**/a[^/]b.php',
      '/**/a[^/]b.php/**/*',
      // git's `?` never crosses a folder; webmozart's would.
      '/**/x[^/]y/**/*',
      '/**/[^a]bc/**/*',
      '/**/[^/]a,b[^/]/**/*',
      '/**/[ab]/**/*',
      '/**/[^/]z/**/*',
      // webmozart escapes `^` and `$` outside a class itself.
      '/**/c^d$/**/*'
    ])
    const user = added(
      phpactorExclude('/work/app', '/work/app', [], ['/work/app/data [raw]', '/work/app/{x}'])
    )
    // `[` as a class holding it; `]` outside a class is itself.
    expect(user).toEqual(['/data [[]raw]/**/*', '/[^/]x[^/]/**/*'])
    for (const glob of [...fromRules, ...user]) expect(glob).not.toContain('\\')
  })
})

describe('phpactorIndexPath', () => {
  it("gives each root and set of exclusions its own folder of the app's, named without either", () => {
    const exclude = phpactorExclude('/work/app', '/work/app', ignoreRules('/work/app', '/var/\n'))
    const path = phpactorIndexPath('/data/language-servers', '/work/app', exclude)
    expect(path).toMatch(/^\/data\/language-servers\/phpactor\/[0-9a-f]{24}$/)
    expect(phpactorIndexPath('/data/language-servers', '/work/app', [...exclude])).toBe(path)
    // Another exclusion, or another root, never reuses an index holding what it leaves out.
    const more = phpactorExclude('/work/app', '/work/app', [], ['/work/app/excluded'])
    expect(phpactorIndexPath('/data/language-servers', '/work/app', more)).not.toBe(path)
    expect(phpactorIndexPath('/data/language-servers', '/work/other', exclude)).not.toBe(path)
  })
})
