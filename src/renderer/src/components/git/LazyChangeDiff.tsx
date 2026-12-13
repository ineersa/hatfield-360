import { lazy, Suspense, useState } from 'react'
import type { ChangeDiffView as ChangeDiffState } from '@/state/hunk-tab-store'
import { EditorLoadBoundary } from '@/components/shell/LazyEditorTabs'
import { importWithRetry } from '@/lib/module-load-retry'

const lazyChangeDiff = () =>
  lazy(() =>
    importWithRetry(() => import('@/components/git/ChangeDiffView')).then((module) => ({
      default: module.ChangeDiffView
    }))
  )

/** The Git view's own diff, whose Monaco editor loads only once a diff is first shown. */
export function LazyChangeDiff({ view }: { view: ChangeDiffState }): React.JSX.Element {
  // A lazy component keeps its failure, so a retry needs a new one.
  const [attempt, setAttempt] = useState(() => ({ id: 0, ChangeDiffView: lazyChangeDiff() }))
  const { ChangeDiffView } = attempt
  return (
    <EditorLoadBoundary
      key={attempt.id}
      hidden={false}
      onRetry={() => setAttempt((last) => ({ id: last.id + 1, ChangeDiffView: lazyChangeDiff() }))}
    >
      <Suspense fallback={null}>
        <ChangeDiffView view={view} />
      </Suspense>
    </EditorLoadBoundary>
  )
}
