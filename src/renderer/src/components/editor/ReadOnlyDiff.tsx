import { useEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { cssFontFamily } from '@/lib/css-font-family'
import { useSettingsStore } from '@/state/settings-store'
import { monaco } from './monaco-environment'
import { useEditorTheme } from './use-editor-theme'

/** Numbers each diff's models, so two diffs of one file never share a model. */
let diffs = 0

/**
 * Two texts side by side in Monaco's diff editor, read-only, with what each side is above it.
 * Its models are its own (never the editor tabs'), named after `path` so the language matches.
 */
export function ReadOnlyDiff({
  path,
  original,
  modified,
  labels,
  className
}: {
  /** The file both texts are versions of, relative or absolute. */
  path: string
  original: string
  modified: string
  labels: { original: string; modified: string }
  className?: string
}): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null)
  const themed = useEditorTheme()
  const fontFamily = useSettingsStore((state) => state.values['editor.fontFamily'])
  const fontSize = useSettingsStore((state) => state.values['editor.fontSize'])
  const lineHeight = useSettingsStore((state) => state.values['editor.lineHeight'])

  useEffect(() => {
    const element = container.current
    if (!element) return undefined
    diffs += 1
    const name = `/${diffs}/${path.replace(/^\/+/, '')}`
    const model = (side: string, text: string) =>
      monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: side, path: name }))
    const models = {
      original: model('hatfield-diff-original', original),
      modified: model('hatfield-diff-modified', modified)
    }
    const instance = monaco.editor.createDiffEditor(element, {
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      renderSideBySide: true,
      // The labels above name a left and a right side.
      useInlineViewWhenSpaceIsLimited: false,
      renderMarginRevertIcon: false,
      minimap: { enabled: false },
      glyphMargin: false,
      fixedOverflowWidgets: true,
      fontFamily: cssFontFamily(fontFamily),
      fontSize,
      lineHeight
    })
    instance.setModel(models)
    return () => {
      // The editor first: models disposed under a diff editor make it throw.
      instance.dispose()
      models.original.dispose()
      models.modified.dispose()
    }
  }, [path, original, modified, fontFamily, fontSize, lineHeight])

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="type-hint grid shrink-0 grid-cols-2 gap-4 pb-1">
        <span className="truncate">{labels.original}</span>
        <span className="truncate">{labels.modified}</span>
      </div>
      <div
        ref={container}
        role="group"
        aria-label={`${labels.original} and ${labels.modified}`}
        // Shown once its theme is set; Monaco's theme colours are set on `.monaco-component`.
        hidden={!themed}
        className="monaco-component min-h-0 flex-1"
      />
    </div>
  )
}
