import { useEffect } from 'react'
import { cn } from '@/lib/class-names'
import { type TasksView, useTaskHistoryStore } from '@/state/task-history-store'

const VIEWS: { view: TasksView; label: string }[] = [
  { view: 'board', label: 'Board' },
  { view: 'history', label: 'History' }
]

/** The tab the arrow keys moved to: each view renders its own header, so it is focused once shown. */
let focusing: TasksView | null = null

/** Board and History, side by side in the Tasks header; the arrow keys move between them. */
export function TasksViewSwitch(): React.JSX.Element {
  const view = useTaskHistoryStore((state) => state.view)
  const setView = useTaskHistoryStore((state) => state.setView)
  useEffect(() => {
    if (focusing !== view) return
    focusing = null
    document.getElementById(`tasks-view-${view}`)?.focus()
  }, [view])
  return (
    <div
      role="tablist"
      aria-label="Tasks view"
      className="flex items-center gap-0.5 rounded-component border border-border p-0.5"
    >
      {VIEWS.map((entry, index) => (
        <button
          key={entry.view}
          id={`tasks-view-${entry.view}`}
          type="button"
          role="tab"
          aria-selected={entry.view === view}
          tabIndex={entry.view === view ? 0 : -1}
          onClick={() => setView(entry.view)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            const next = VIEWS[(index + 1) % VIEWS.length]
            if (next === undefined) return
            focusing = next.view
            setView(next.view)
          }}
          className={cn(
            'type-body rounded-component px-2.5 py-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            entry.view === view
              ? 'bg-selection-inactive text-foreground'
              : 'text-muted-foreground hover:bg-hover hover:text-foreground'
          )}
        >
          {entry.label}
        </button>
      ))}
    </div>
  )
}
