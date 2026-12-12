import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { markdownMenuItems } from '@/components/text-menu/markdown-menu-items'
import { TextContextMenu } from '@/components/text-menu/TextContextMenu'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '@/lib/class-names'
import { cssFontFamily } from '@/lib/css-font-family'
import { useEditorTabStore } from '@/state/editor-tab-store'
import { useFileTreeStore } from '@/state/file-tree-store'
import { useSettingsStore } from '@/state/settings-store'
import { markdownPreviewScroll, setMarkdownPreviewScroll } from '@/state/editor-view-states'
import { editorDocument } from './editor-documents'
import {
  headingSlug,
  innermostRoot,
  markdownImagePath,
  markdownLinkTarget
} from './markdown-link-target'

export const isMarkdown = (path: string): boolean => /\.(md|markdown)$/i.test(path)

/** A heading a link in another file's preview points at, scrolled to once that file shows. */
const pendingHeadings = new Map<string, string>()

/** Scrolls the preview to the heading whose anchor is `slug`; false when there is none. */
function scrollToHeading(container: HTMLElement | null, slug: string): boolean {
  if (!container) return false
  const seen = new Map<string, number>()
  const wanted = slug.toLowerCase()
  for (const heading of container.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (headingSlug(heading.textContent, seen) !== wanted) continue
    heading.scrollIntoView({ block: 'start' })
    return true
  }
  return false
}

/** The workspace folder or linked worktree the file is in. */
const rootOf = (path: string): string | null =>
  innermostRoot(
    path,
    useFileTreeStore.getState().roots.flatMap((root) => [root.path, ...root.worktrees])
  )

/** Follows a link: a web page opens in the browser, a heading or a file in the app. */
function follow(href: string, from: string, container: HTMLElement | null): void {
  const target = markdownLinkTarget(href, from, rootOf(from))
  if (target === null) return
  if (target.kind === 'web') {
    window.desktop
      .openWebLink(target.url)
      .catch((error: unknown) => console.error('Opening the link failed:', error))
    return
  }
  if (target.kind === 'heading' || target.path === from) {
    if (target.slug !== null) scrollToHeading(container, target.slug)
    return
  }
  const { open, setMarkdownMode, tabs } = useEditorTabStore.getState()
  const mode = tabs.find((each) => each.path === from)?.markdownMode
  open(target.path)
  if (!isMarkdown(target.path)) return
  if (target.slug !== null) pendingHeadings.set(target.path, target.slug)
  // Shown rendered, beside its source when the linking file is.
  const tab = useEditorTabStore.getState().tabs.find((each) => each.path === target.path)
  if (tab?.markdownMode === 'source') {
    setMarkdownMode(target.path, mode === 'split' ? 'split' : 'preview')
  }
}

/** The Markdown file whose preview an image is in. */
const MarkdownFile = createContext('')

/**
 * An image of the workspace, read through main as bytes shown from a `blob:` URL; anything else
 * (web images could track the reader, SVG can run script) shows its description instead.
 */
function MarkdownImage({
  src,
  alt
}: {
  src: string | undefined
  alt: string | undefined
}): React.JSX.Element {
  const from = useContext(MarkdownFile)
  const path = src ? markdownImagePath(src, from, rootOf(from)) : null
  const [shown, setShown] = useState<{ path: string; url: string } | null>(null)

  useEffect(() => {
    if (path === null) return undefined
    let current = true
    let url: string | null = null
    window.desktop
      .readImage(path)
      .then((image) => {
        if (!current || image === null) return
        url = URL.createObjectURL(new Blob([image.bytes], { type: image.type }))
        setShown({ path, url })
      })
      .catch((error: unknown) => console.error('Reading the image failed:', error))
    return () => {
      current = false
      if (url === null) return
      const revoked = url
      URL.revokeObjectURL(revoked)
      setShown((previous) => (previous?.url === revoked ? null : previous))
    }
  }, [path])

  if (path === null || shown?.path !== path) {
    return <span className="markdown-image">[{alt || 'image'}]</span>
  }
  return <img src={shown.url} alt={alt ?? ''} />
}

const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        // The window never navigates: the app follows the link itself, or nothing happens.
        event.preventDefault()
        const preview = event.currentTarget.closest<HTMLElement>('[data-markdown-path]')
        const from = preview?.dataset['markdownPath']
        if (href !== undefined && preview && from !== undefined) follow(href, from, preview)
      }}
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) => <MarkdownImage src={src} alt={alt} />
}

/**
 * The rendered preview of a Markdown tab, following its text as it is edited. Raw HTML in the file
 * is skipped, so nothing in it becomes a script, a frame or a remote load.
 */
export function MarkdownPreview({
  path,
  beside
}: {
  path: string
  /** Shown beside the source, in a Markdown tab's split mode. */
  beside: boolean
}): React.JSX.Element {
  const fontFamily = useSettingsStore((state) => state.values['editor.fontFamily'])
  const container = useRef<HTMLDivElement>(null)
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscription = editorDocument(path)?.onDidChangeContent(onChange)
      return () => subscription?.dispose()
    },
    [path]
  )
  const text = useSyncExternalStore(subscribe, () => editorDocument(path)?.getValue() ?? '')

  // Code in the preview uses the editor's font.
  useLayoutEffect(() => {
    container.current?.style.setProperty('--editor-font-family', cssFontFamily(fontFamily))
  }, [fontFamily])

  /** Where the preview is being put back to, until it gets there or the reader scrolls. */
  const restoring = useRef<number | null>(null)

  // Opened from a link to one of its headings, or else back where it was last scrolled to: again as
  // its images load and lengthen it.
  useLayoutEffect(() => {
    const element = container.current
    const content = element?.firstElementChild
    if (!element || !content) return undefined
    const slug = pendingHeadings.get(path)
    if (slug !== undefined) {
      pendingHeadings.delete(path)
      scrollToHeading(element, slug)
      return undefined
    }
    const top = markdownPreviewScroll(path)
    if (top === undefined) return undefined
    restoring.current = top
    const restore = (): void => {
      if (restoring.current !== null) element.scrollTop = restoring.current
    }
    restore()
    const observer = new ResizeObserver(restore)
    observer.observe(content)
    const stop = (): void => {
      restoring.current = null
    }
    const events = ['wheel', 'pointerdown', 'keydown'] as const
    for (const event of events) element.addEventListener(event, stop, { passive: true })
    return () => {
      stop()
      observer.disconnect()
      for (const event of events) element.removeEventListener(event, stop)
    }
  }, [path])

  return (
    <TextContextMenu renderItems={markdownMenuItems}>
      <div
        ref={container}
        aria-label="Markdown preview"
        data-markdown-path={path}
        onScroll={(event) => {
          const { scrollTop } = event.currentTarget
          // Short of the place being restored, the preview is still waiting for its images.
          if (restoring.current !== null) {
            if (Math.abs(scrollTop - restoring.current) >= 1) return
            restoring.current = null
          }
          setMarkdownPreviewScroll(path, scrollTop)
        }}
        className={cn(
          'min-h-0 min-w-0 flex-1 overflow-y-auto px-8 py-6',
          beside && 'border-l border-separator'
        )}
      >
        <div data-text-scope className="markdown-preview">
          <MarkdownFile.Provider value={path}>
            <Markdown remarkPlugins={[remarkGfm]} skipHtml components={COMPONENTS}>
              {text}
            </Markdown>
          </MarkdownFile.Provider>
        </div>
      </div>
    </TextContextMenu>
  )
}
