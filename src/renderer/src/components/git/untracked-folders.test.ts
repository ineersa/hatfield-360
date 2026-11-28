import { describe, expect, it } from 'vitest'
import type { ChangedFile } from '../../../../shared/source-control-api'
import { changeTreeRows, fileKey, type GitGroup } from './change-tree-rows'
import {
  chosenUntracked,
  entryCount,
  foldFolder,
  type FolderListing,
  stillListed,
  toggleAllUntracked,
  toggleUntracked,
  uncheckBlocked,
  untrackedCheckState,
  unversionedCheckState
} from './untracked-folders'

const entry = (path: string, kind: 'file' | 'folder' | 'repository' = 'file'): ChangedFile => ({
  path,
  absolutePath: `/app/${path}`,
  originalPath: null,
  kind: 'untracked',
  nestedRepository: kind === 'repository',
  folder: kind === 'folder'
})

const app: GitGroup = {
  project: '/app',
  root: '/app',
  name: 'app',
  worktree: false,
  parent: null,
  status: 'git',
  branch: 'main',
  upstream: null,
  ahead: null,
  behind: null,
  operation: null,
  files: [entry('data', 'folder'), entry('new.ts')]
}

const loaded = (...entries: ChangedFile[]): FolderListing => ({
  status: 'loaded',
  entries,
  more: 0
})

/** `data` unfolded with `data/deep` unfolded inside it. */
const open = new Map<string, FolderListing>([
  [
    fileKey('/app', 'data'),
    loaded(entry('data/deep', 'folder'), entry('data/lib', 'repository'), entry('data/a.csv'))
  ],
  [fileKey('/app', 'data/deep'), loaded(entry('data/deep/b.csv'), entry('data/deep/c.csv'))]
])

const keys = (...paths: string[]): Set<string> =>
  new Set(paths.map((path) => fileKey('/app', path)))
const paths = (set: ReadonlySet<string>): string[] =>
  [...set].map((key) => key.slice(key.indexOf('\0') + 1)).toSorted()

/** The listing notes the rows show for `data` unfolded with `listing`. */
const listingNotes = (listing: FolderListing) =>
  changeTreeRows(
    [app],
    new Set(),
    new Set(['/app']),
    new Map([[fileKey('/app', 'data'), listing]])
  ).flatMap((row) => (row.type === 'listing' ? [row.note] : []))

describe('changeTreeRows with untracked folders', () => {
  it('follows an unfolded folder with its entries, one level deeper, and says what a listing lacks', () => {
    const more = new Map([
      ...open,
      [
        fileKey('/app', 'data/deep'),
        { status: 'loaded', entries: [entry('data/deep/b.csv')], more: 3 }
      ]
    ] as [string, FolderListing][])
    const rows = changeTreeRows([app], new Set(), new Set(['/app']), more)

    expect(
      rows
        .slice(2)
        .map((row) => [
          row.type,
          'depth' in row ? row.depth : null,
          row.type === 'file' ? row.file.path : row.type === 'listing' ? row.note : null
        ])
    ).toEqual([
      ['file', 2, 'data'],
      ['file', 3, 'data/deep'],
      ['file', 4, 'data/deep/b.csv'],
      ['listing', 4, { more: 3 }],
      ['file', 3, 'data/lib'],
      ['file', 3, 'data/a.csv'],
      ['file', 2, 'new.ts']
    ])
  })

  it('shows a folder still loading, and one with nothing left in it', () => {
    expect(listingNotes({ status: 'loading' })).toEqual(['loading'])
    expect(listingNotes(loaded())).toEqual(['empty'])
    expect(listingNotes({ status: 'failed', message: 'git broke' })).toEqual([
      { failed: 'git broke' }
    ])
  })
})

describe('toggleUntracked', () => {
  it('checks a folder, taking in what was checked inside it', () => {
    const next = toggleUntracked(
      '/app',
      'data',
      keys('data/a.csv', 'data/deep/b.csv', 'new.ts'),
      open
    )

    expect(paths(next)).toEqual(['data', 'new.ts'])
    expect(untrackedCheckState('/app', entry('data/deep/c.csv'), next)).toBe('checked')
  })

  it('unchecks one file of a checked folder, leaving everything else in it checked', () => {
    const next = toggleUntracked('/app', 'data/deep/b.csv', keys('data'), open)

    // The nested repository can't be added, so it doesn't take the folder's place.
    expect(paths(next)).toEqual(['data/a.csv', 'data/deep/c.csv'])
    expect(
      chosenUntracked(app, open, next)
        .map((file) => file.path)
        .toSorted()
    ).toEqual(['data/a.csv', 'data/deep/c.csv'])
  })

  it('keeps a checked folder whole while a folder in the way is not fully listed', () => {
    const truncated = new Map(open).set(fileKey('/app', 'data'), {
      status: 'loaded',
      entries: [entry('data/deep', 'folder'), entry('data/a.csv')],
      more: 4000
    })
    const loading = new Map(open).set(fileKey('/app', 'data/deep'), { status: 'loading' })

    for (const listings of [truncated, loading]) {
      expect(uncheckBlocked('/app', 'data/deep/b.csv', keys('data'), listings)).toBe(true)
      expect(paths(toggleUntracked('/app', 'data/deep/b.csv', keys('data'), listings))).toEqual([
        'data'
      ])
    }
    expect(uncheckBlocked('/app', 'data/deep/b.csv', keys('data'), open)).toBe(false)
    expect(uncheckBlocked('/app', 'data/a.csv', keys(), truncated)).toBe(false)
  })

  it('shows a nested repository in a checked folder unchecked, since adding the folder leaves it out', () => {
    expect(untrackedCheckState('/app', entry('data/lib', 'repository'), keys('data'))).toBe(
      'unchecked'
    )
  })

  it('checks and unchecks a single file inside a folder on its own', () => {
    const checked = toggleUntracked('/app', 'data/a.csv', new Set(), open)
    expect(paths(checked)).toEqual(['data/a.csv'])
    expect(untrackedCheckState('/app', entry('data', 'folder'), checked)).toBe('mixed')
    expect(untrackedCheckState('/app', entry('data/deep', 'folder'), checked)).toBe('unchecked')

    expect(paths(toggleUntracked('/app', 'data/a.csv', checked, open))).toEqual([])
  })
})

describe('the Unversioned Files check', () => {
  it('checks what git lists, folders as a whole, and is mixed with only some of it checked', () => {
    expect(unversionedCheckState(app, keys('data/a.csv'))).toBe('mixed')

    const all = toggleAllUntracked(app, keys('data/a.csv'))
    expect(paths(all)).toEqual(['data', 'new.ts'])
    expect(unversionedCheckState(app, all)).toBe('checked')

    expect(paths(toggleAllUntracked(app, all))).toEqual([])
  })
})

describe('unfolded folders across refreshes', () => {
  it('folds a folder with everything unfolded inside it', () => {
    expect([...foldFolder(open, fileKey('/app', 'data')).keys()]).toEqual([])
    expect([...foldFolder(open, fileKey('/app', 'data/deep')).keys()]).toEqual([
      fileKey('/app', 'data')
    ])
  })

  it('keeps a folder unfolded while git, or its parent folder, still lists it', () => {
    expect(paths(stillListed([app], open))).toEqual(['data', 'data/deep'])
    // data was added: git no longer lists it, so neither it nor anything inside stays open.
    expect(paths(stillListed([{ ...app, files: [entry('new.ts')] }], open))).toEqual([])
    const withoutDeep = new Map(open).set(fileKey('/app', 'data'), loaded(entry('data/a.csv')))
    expect(paths(stillListed([app], withoutDeep))).toEqual(['data'])
  })
})

describe('entryCount', () => {
  it('counts files and folders, a nested repository as a folder', () => {
    expect(entryCount([entry('a'), entry('b')])).toBe('2 files')
    expect(entryCount([entry('data', 'folder')])).toBe('1 folder')
    expect(entryCount([entry('data', 'folder'), entry('lib', 'repository'), entry('a')])).toBe(
      '2 folders, 1 file'
    )
  })
})
