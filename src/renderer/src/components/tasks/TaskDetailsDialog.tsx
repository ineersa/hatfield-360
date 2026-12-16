import { useState } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { ChevronLeft, ChevronRight, ExternalLink, GitPullRequest } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { ageText } from '@/lib/elapsed-time'
import type { BoardRepository } from '@/state/task-board-sync'
import type { WorkflowStage } from '../../../../shared/task-board-api'
import { TaskBody } from './TaskBody'
import { TASK_STAGES } from './task-stages'
import type { BoardTask } from './visible-tasks'

/** Links main built or checked: the repository's own issue and pull request pages. */
const openLink = (url: string): void => {
  window.desktop
    .openWebLink(url)
    .catch((error: unknown) => console.error('Opening the link failed:', error))
}

function StageBadge({ stage }: { stage: WorkflowStage }): React.JSX.Element {
  const { Icon, glyph, label, surface } = TASK_STAGES[stage]
  return (
    <span
      className={cn('flex items-center gap-1 rounded-component px-1.5 text-foreground', surface)}
    >
      <Icon className={cn('size-3.5', glyph)} aria-hidden />
      {label}
    </span>
  )
}

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="type-hint">{term}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  )
}

const boardBody = (entry: BoardTask, repository: BoardRepository): React.JSX.Element => (
  <TaskBody key={entry.key} entry={entry} repository={repository} />
)

/**
 * The selected task's issue as written, read-only, with previous and next through the board's
 * visible tasks.
 */
export function TaskDetailsDialog({
  tasks,
  selected,
  repositories,
  opener,
  onSelect,
  onClose,
  body = boardBody,
  closeLabel = 'Back to board'
}: {
  /** The visible tasks in board order. */
  tasks: readonly BoardTask[]
  selected: string | null
  /** The task whose card opened the dialog: it gets the focus back on close. */
  opener: string | null
  repositories: ReadonlyMap<string, BoardRepository>
  onSelect: (key: string) => void
  onClose: () => void
  /** The issue body of the task shown: the board's own unless History shows it. */
  body?: (entry: BoardTask, repository: BoardRepository) => React.ReactNode
  closeLabel?: string
}): React.JSX.Element {
  // The last task shown stays while the dialog closes.
  const [shown, setShown] = useState(selected)
  if (selected !== null && selected !== shown) setShown(selected)
  const index = tasks.findIndex((each) => each.key === shown)
  const entry = tasks[index]
  const repository = entry === undefined ? undefined : repositories.get(entry.repository)
  const previous = tasks[index - 1]
  const next = tasks[index + 1]
  return (
    <Dialog
      open={selected !== null && entry !== undefined}
      onOpenChange={(open) => (open ? undefined : onClose())}
    >
      {entry === undefined || repository === undefined ? null : (
        <DialogContent
          className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
          onCloseAutoFocus={(event) => {
            // Without a trigger the dialog would drop the focus; the card scrolls back into view.
            event.preventDefault()
            if (opener !== null)
              document
                .querySelector<HTMLElement>(`[data-task-key="${CSS.escape(opener)}"]`)
                ?.focus()
          }}
        >
          <div className="flex shrink-0 flex-col gap-2 border-b border-separator px-6 pt-5 pb-4 pr-12">
            <div className="type-hint flex flex-wrap items-center gap-2">
              <span>{repository.id}</span>
              <span className="tabular-nums">#{entry.task.number}</span>
              <StageBadge stage={entry.task.stage} />
              {entry.task.closed ? <span>Closed on GitHub</span> : null}
            </div>
            <DialogPrimitive.Title className="type-display leading-snug">
              {entry.task.title}
            </DialogPrimitive.Title>
            <DialogDescription className={cn(entry.task.excerpt === '' && 'sr-only')}>
              {entry.task.excerpt === '' ? 'No description.' : entry.task.excerpt}
            </DialogDescription>
          </div>
          {/* A new task starts at the top of its description and details; the focus stays on the dialog's controls. */}
          <div
            key={entry.key}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden"
          >
            <section
              aria-label="Issue description"
              tabIndex={0}
              className="min-w-0 flex-1 px-6 py-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:overflow-y-auto"
            >
              {body(entry, repository)}
            </section>
            <dl className="flex shrink-0 flex-col gap-3 border-t border-separator px-6 py-4 md:w-64 md:overflow-y-auto md:border-t-0 md:border-l">
              <Detail term={repository.projects.length === 1 ? 'Project' : 'Projects'}>
                {repository.projects.join(', ')}
              </Detail>
              <Detail term={repository.field}>{TASK_STAGES[entry.task.stage].label}</Detail>
              <Detail term="Assigned to">
                {entry.task.assignees.length === 0 ? 'No one' : entry.task.assignees.join(', ')}
              </Detail>
              {entry.task.pullRequests.length === 0 ? null : (
                <Detail term="Pull requests">
                  <span className="flex flex-col items-start gap-1">
                    {entry.task.pullRequests.map((pullRequest) => (
                      <button
                        key={pullRequest.url}
                        type="button"
                        onClick={() => openLink(pullRequest.url)}
                        className="flex items-center gap-1 text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <GitPullRequest className="size-3.5" aria-hidden />#{pullRequest.number}
                        <span className="type-hint">{pullRequest.state.toLowerCase()}</span>
                      </button>
                    ))}
                  </span>
                </Detail>
              )}
              {entry.task.branches.length === 0 ? null : (
                <Detail term={entry.task.branches.length === 1 ? 'Branch' : 'Branches'}>
                  <span className="font-mono">{entry.task.branches.join(', ')}</span>
                </Detail>
              )}
              {entry.task.author === null ? null : (
                <Detail term="Author">{entry.task.author}</Detail>
              )}
              <Detail term="Last update">
                <time dateTime={entry.task.updatedAt} title={entry.task.updatedAt}>
                  {ageText(Date.parse(entry.task.updatedAt))}
                </time>
              </Detail>
            </dl>
          </div>
          <DialogFooter className="shrink-0 items-center border-t border-separator px-6 py-3 sm:justify-between">
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Previous task"
                disabled={previous === undefined}
                onClick={() => previous && onSelect(previous.key)}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <span className="type-hint tabular-nums">
                {index + 1} of {tasks.length}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Next task"
                disabled={next === undefined}
                onClick={() => next && onSelect(next.key)}
              >
                <ChevronRight aria-hidden />
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => openLink(entry.task.url)}>
                Open on GitHub
                <ExternalLink aria-hidden />
              </Button>
              <DialogClose asChild>
                <Button>{closeLabel}</Button>
              </DialogClose>
            </div>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
