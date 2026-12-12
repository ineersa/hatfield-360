import { beforeEach, expect, test } from 'vitest'
import { useEditorTabStore } from './editor-tab-store'

const store = useEditorTabStore.getState

beforeEach(() => useEditorTabStore.setState(useEditorTabStore.getInitialState()))

test('closed tabs stack latest first, each path once, with their Markdown preview', () => {
  store().open('/w/a.ts')
  store().open('/w/b.md')
  store().togglePreview('/w/b.md')
  store().close('/w/a.ts')
  store().close('/w/b.md')
  store().open('/w/a.ts')
  store().close('/w/a.ts')
  expect(store().recentlyClosed).toEqual([
    { path: '/w/a.ts', preview: false },
    { path: '/w/b.md', preview: true }
  ])
})

test('a closed file opened again is no longer on the closed tab stack', () => {
  store().open('/w/a.ts')
  store().open('/w/b.ts')
  store().close('/w/a.ts')
  store().close('/w/b.ts')
  store().open('/w/a.ts')
  expect(store().recentlyClosed).toEqual([{ path: '/w/b.ts', preview: false }])
})

test('a renamed tab is recent and closed under its new path only', () => {
  store().open('/w/new.ts')
  store().close('/w/new.ts')
  store().open('/w/old.ts')
  store().open('/w/b.ts')
  store().retarget('/w/old.ts', '/w/new.ts')
  expect(store().recentFiles).toEqual(['/w/b.ts', '/w/new.ts'])
  expect(store().recentlyClosed).toEqual([])
  store().close('/w/new.ts')
  expect(store().recentlyClosed).toEqual([{ path: '/w/new.ts', preview: false }])
})

test('the closed tab stack keeps the latest 20', () => {
  for (let index = 1; index <= 25; index += 1) {
    store().open(`/w/${index}.ts`)
    store().close(`/w/${index}.ts`)
  }
  const paths = store().recentlyClosed.map((closed) => closed.path)
  expect(paths).toHaveLength(20)
  expect(paths[0]).toBe('/w/25.ts')
  expect(paths.at(-1)).toBe('/w/6.ts')
})

test('a reopened tab comes back active, as it was, and leaves the stack; a dropped one only leaves', () => {
  store().open('/w/a.ts')
  store().open('/w/b.md')
  store().togglePreview('/w/b.md')
  store().close('/w/b.md')
  store().close('/w/a.ts')
  const [a, b] = store().recentlyClosed
  if (!a || !b) throw new Error('Both tabs should be on the stack')
  store().takeClosed(a, false)
  expect(store().tabs).toEqual([])
  store().takeClosed(b, true)
  expect(store().tabs.map(({ path, preview }) => ({ path, preview }))).toEqual([
    { path: '/w/b.md', preview: true }
  ])
  expect(store().activePath).toBe('/w/b.md')
  expect(store().recentlyClosed).toEqual([])
})

test('recent files are the files last opened or shown, latest first, each once, at most 30', () => {
  for (let index = 1; index <= 32; index += 1) store().open(`/w/${index}.ts`)
  store().activate('/w/10.ts')
  expect(store().recentFiles.slice(0, 3)).toEqual(['/w/10.ts', '/w/32.ts', '/w/31.ts'])
  expect(store().recentFiles).toHaveLength(30)
  expect(store().recentFiles.at(-1)).toBe('/w/3.ts')
})

test("another workspace's tabs bring its own closed tabs and recent files, none of this one's", () => {
  store().open('/one/a.ts')
  store().close('/one/a.ts')
  store().restore(['/two/b.ts'], '/two/b.ts', {
    recentlyClosed: [{ path: '/two/c.ts', preview: false }],
    recentFiles: ['/two/b.ts', '/two/c.ts']
  })
  expect(store().recentlyClosed).toEqual([{ path: '/two/c.ts', preview: false }])
  expect(store().recentFiles).toEqual(['/two/b.ts', '/two/c.ts'])
})
