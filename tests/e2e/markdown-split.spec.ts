import { expect, test, type Page } from '@playwright/test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { editor, openFile, showView, tab, typeAtEnd } from './editor-page'
import { makeTempDir, saveScreenshot, withApp } from './launch-app'
import { seedWorkspace } from './workspace-seed'

/** A 2×2 red PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
  'base64'
)
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>window.ranFromSvg = 1</script></svg>'

const preview = (page: Page) => page.getByLabel('Markdown preview')
const modeButton = (page: Page, name: 'Source' | 'Split' | 'Preview') =>
  page.getByRole('group', { name: 'Markdown view' }).getByRole('button', { name, exact: true })

/**
 * A folder `app` in the workspace with `files`, beside a PNG outside it; `session` is written as the
 * default workspace's saved Files view, with paths relative to `app`.
 */
async function withMarkdownProject(
  files: Record<string, string | Buffer>,
  session: ((app: string) => unknown) | null,
  run: (page: Page) => Promise<void>
): Promise<void> {
  const [dir, cleanDir] = await makeTempDir('markdown-split')
  const app = join(await realpath(dir), 'app')
  await mkdir(app)
  await writeFile(join(dir, 'outside.png'), PNG)
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(dirname(join(app, name)), { recursive: true })
    await writeFile(join(app, name), contents)
  }
  const [userData, cleanUserData] = await seedWorkspace([{ path: app, kind: 'folder' }])
  if (session) {
    const sessions = { version: 1, sessions: [{ workspace: '', session: session(app) }] }
    await writeFile(join(userData, 'files-sessions.json'), JSON.stringify(sessions))
  }
  try {
    await withApp(
      async (_app, page) => {
        await showView(page, 'Files')
        await run(page)
      },
      { userDataDir: userData }
    )
  } finally {
    await cleanUserData()
    await cleanDir()
  }
}

test('Markdown tabs show the source, the source beside its live preview, or the preview, with workspace images only', async () => {
  const filler = Array.from({ length: 80 }, (_, index) => `Paragraph ${index}.`).join('\n\n')
  const readme = [
    '# Top',
    '',
    '![local shot](../img/shot.png) ![root shot](/img/my%20pic.png?v=2)',
    '',
    '![remote](https://example.com/x.png) ![escape](../../outside.png)',
    '![vector](../img/logo.svg) ![renamed](/img/fake.png) ![data](data:image/png;base64,AAAA)',
    '',
    filler,
    '',
    '## End',
    ''
  ].join('\n')
  await withMarkdownProject(
    {
      'docs/README.md': readme,
      'img/shot.png': PNG,
      'img/my pic.png': PNG,
      'img/logo.svg': SVG,
      'img/fake.png': SVG,
      'notes.txt': 'notes\n'
    },
    null,
    async (page) => {
      const remote: string[] = []
      page.on('request', (request) => {
        if (request.url().includes('example.com')) remote.push(request.url())
      })
      await openFile(page, 'app', 'docs', 'README.md')
      await expect(modeButton(page, 'Source')).toHaveAttribute('aria-pressed', 'true')
      await expect(preview(page)).toBeHidden()

      // Split: the editor and its preview side by side; the preview follows the edits.
      await modeButton(page, 'Split').click()
      await expect(modeButton(page, 'Split')).toHaveAttribute('aria-pressed', 'true')
      await expect(editor(page)).toBeVisible()
      await expect(preview(page).getByRole('heading', { name: 'Top' })).toBeVisible()
      const editorBox = await editor(page).boundingBox()
      const previewBox = await preview(page).boundingBox()
      expect(editorBox && previewBox && editorBox.x + editorBox.width <= previewBox.x).toBe(true)

      // Workspace images show, read through main; nothing else is loaded.
      const local = preview(page).getByRole('img', { name: 'local shot' })
      await expect(local).toHaveJSProperty('naturalWidth', 2)
      await expect(local).toHaveAttribute('src', /^blob:/)
      await expect(preview(page).getByRole('img', { name: 'root shot' })).toHaveJSProperty(
        'naturalWidth',
        2
      )
      for (const blocked of ['remote', 'escape', 'vector', 'renamed', 'data']) {
        await expect(preview(page)).toContainText(`[${blocked}]`)
      }
      await expect(preview(page).locator('img')).toHaveCount(2)
      await saveScreenshot(page, 'markdown-split')

      await typeAtEnd(page, '\n## Typed live')
      await expect(preview(page).getByRole('heading', { name: 'Typed live' })).toBeVisible()
      await page.keyboard.press('ControlOrMeta+S')
      await expect(tab(page, 'README.md')).toBeVisible()

      // Toggle Markdown Preview's key steps Split, Preview, Source, Split.
      await page.keyboard.press('ControlOrMeta+Shift+KeyV')
      await expect(modeButton(page, 'Preview')).toHaveAttribute('aria-pressed', 'true')
      await expect(editor(page)).toBeHidden()
      await page.keyboard.press('ControlOrMeta+Shift+KeyV')
      await expect(modeButton(page, 'Source')).toHaveAttribute('aria-pressed', 'true')
      await expect(preview(page)).toBeHidden()
      await expect(editor(page)).toBeVisible()
      await page.keyboard.press('ControlOrMeta+Shift+KeyV')
      await expect(modeButton(page, 'Split')).toHaveAttribute('aria-pressed', 'true')

      // The preview stays where it was scrolled, past the Source mode and another tab.
      await modeButton(page, 'Preview').click()
      const end = preview(page).getByRole('heading', { name: 'End' })
      const top = preview(page).getByRole('heading', { name: 'Top' })
      await end.scrollIntoViewIfNeeded()
      await expect(top).not.toBeInViewport()
      await modeButton(page, 'Source').click()
      await expect(preview(page)).toBeHidden()
      await modeButton(page, 'Preview').click()
      await expect(end).toBeInViewport()
      await expect(top).not.toBeInViewport()
      await openFile(page, 'app', 'notes.txt')
      await expect(preview(page)).toBeHidden()
      await tab(page, 'README.md').click()
      await expect(end).toBeInViewport()
      await expect(top).not.toBeInViewport()

      expect(await page.evaluate<unknown>('window.ranFromSvg')).toBeUndefined()
      expect(remote).toEqual([])
    }
  )
})

test('Markdown tabs come back in their saved modes, older sessions included', async () => {
  await withMarkdownProject(
    { 'split.md': '# Split here\n', 'shown.md': '# Shown here\n', 'old.md': '# Old here\n' },
    (app) => ({
      expanded: [app],
      hideIgnored: false,
      tabs: [
        { path: join(app, 'shown.md'), view: null, markdownMode: 'preview' },
        // Saved before tabs had a mode: the source.
        { path: join(app, 'split.md'), view: null }
      ],
      activePath: join(app, 'shown.md'),
      // Saved before tabs had a mode: the closed tab showed its preview.
      recentlyClosed: [{ path: join(app, 'old.md'), preview: true }],
      recentFiles: []
    }),
    async (page) => {
      await expect(tab(page, 'shown.md')).toHaveAttribute('aria-selected', 'true')
      await expect(modeButton(page, 'Preview')).toHaveAttribute('aria-pressed', 'true')
      await expect(preview(page).getByRole('heading', { name: 'Shown here' })).toBeVisible()
      await tab(page, 'split.md').click()
      await expect(modeButton(page, 'Source')).toHaveAttribute('aria-pressed', 'true')
      await expect(preview(page)).toBeHidden()
      await page.keyboard.press('ControlOrMeta+Shift+KeyT')
      await expect(tab(page, 'old.md')).toHaveAttribute('aria-selected', 'true')
      await expect(modeButton(page, 'Preview')).toHaveAttribute('aria-pressed', 'true')
      await expect(preview(page).getByRole('heading', { name: 'Old here' })).toBeVisible()
    }
  )
})
