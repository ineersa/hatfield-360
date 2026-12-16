import { useRef, useState } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { ChevronLeft, ChevronRight, ExternalLink, GitBranch, GitPullRequest, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'
import { ageText } from '@/lib/elapsed-time'
import type { BoardRepository } from '@/state/task-board-sync'
import type { WorkflowStage } from '../../../../shared/task-board-api'
import { TaskBody } from './TaskBody'
import { TaskProjectMark } from './TaskProjectMark'
import { TaskTerminalsDetail } from './TaskTerminals'
import { TASK_STAGES } from './task-stages'
import type { BoardTask } from './visible-tasks'

/** Links main built or checked: the repository's own issue and pull request pages. */
const openLink = (url: string): void => {
  window.desktop
    .openWebLink(url)
    .catch((error: unknown) => console.error('Opening the link failed:', error))
}

function StageBadge({ stage }: { stage: WorkflowStage }): React.JSX.Element {
  const { Icon, glyph, label, tint } = TASK_STAGES[stage]
  return (
    <span className={cn('flex w-fit items-center gap-1 rounded-full px-2 text-foreground', tint)}>
      <Icon className={cn('size-3.5 shrink-0', glyph)} aria-hidden />
      {label}
    </span>
  )
}

function Detail({
  term,
  className,
  children
}: {
  term: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('flex flex-col gap-0.5', className)}>
      <dt className="type-hint">{term}</dt>
      <dd className="type-body min-w-0 break-words">{children}</dd>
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
  closeLabel = 'Back to board',
  terminals = false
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
  /** The task's linked terminals and agent launches: the board's reader only, never History's. */
  terminals?: boolean
}): React.JSX.Element {
  // The last task shown stays while the dialog closes.
  const [shown, setShown] = useState(selected)
  if (selected !== null && selected !== shown) setShown(selected)
  const index = tasks.findIndex((each) => each.key === shown)
  const entry = tasks[index]
  const repository = entry === undefined ? undefined : repositories.get(entry.repository)
  const previous = tasks[index - 1]
  const next = tasks[index + 1]
  // Stepping onto the first or last task disables the focused button; the focus moves to its description.
  const focusDescription = useRef(false)
  const step = (target: BoardTask, edge: boolean): void => {
    focusDescription.current = edge
    onSelect(target.key)
  }
  return (
    <Dialog
      open={selected !== null && entry !== undefined}
      onOpenChange={(open) => (open ? undefined : onClose())}
    >
      {entry === undefined || repository === undefined ? null : (
        <DialogContent
          aria-describedby={undefined}
          showCloseButton={false}
          className="top-[4vh] bottom-[4vh] flex w-[min(100rem,calc(100vw-4rem))] max-w-none translate-y-0 flex-col gap-0 overflow-hidden rounded-popup border-dialog-border bg-dialog p-0 sm:max-w-none"
          onCloseAutoFocus={(event) => {
            // Without a trigger the dialog would drop the focus; the card scrolls back into view.
            event.preventDefault()
            if (opener !== null)
              document
                .querySelector<HTMLElement>(`[data-task-key="${CSS.escape(opener)}"]`)
                ?.focus()
          }}
        >
          {/* A new task starts at the top of its description and details; the focus stays on the dialog's controls. */}
          <div
            key={entry.key}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden"
          >
            <div className="min-w-0 flex-1 md:overflow-y-auto">
              <div className="task-reader mx-auto px-6 pt-5 pb-8 md:px-10 md:pt-7">
                <div className="type-hint flex flex-wrap items-center gap-x-2.5 gap-y-1 text-status-foreground">
                  <TaskProjectMark repository={repository.id} name={repository.name} />
                  <span className="tabular-nums">#{entry.task.number}</span>
                  {/* The sidebar names the stage beside the text from md up. */}
                  <span className="md:hidden">
                    <StageBadge stage={entry.task.stage} />
                  </span>
                  {entry.task.closed ? (
                    <span className="rounded-component border border-border px-1.5">
                      Closed on GitHub
                    </span>
                  ) : null}
                  <span className="flex-1" />
                  {/* In the scrolling column, not over it: the footer's close button stays in reach. */}
                  <DialogClose asChild>
                    <Button variant="ghost" size="icon" aria-label="Close" className="-my-1">
                      <X aria-hidden />
                    </Button>
                  </DialogClose>
                </div>
                <DialogPrimitive.Title className="type-display mt-2.5 leading-snug break-words text-balance">
                  {entry.task.title}
                </DialogPrimitive.Title>
                <section
                  ref={(node) => {
                    // Each task mounts its own description (the panes are keyed by task).
                    if (node === null || !focusDescription.current) return
                    focusDescription.current = false
                    node.focus({ preventScroll: true })
                  }}
                  aria-label="Issue description"
                  tabIndex={0}
                  className="mt-5 border-t border-separator pt-5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-dialog focus-visible:outline-none"
                >
                  {body(entry, repository)}
                </section>
              </div>
            </div>
            <dl className="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] content-start gap-5 border-t border-separator bg-island/50 px-6 py-5 md:flex md:w-80 md:flex-col md:overflow-y-auto md:border-t-0 md:border-l 2xl:w-96">
              {/* Below md the header row names the stage. */}
              <Detail term={repository.field} className="max-md:hidden">
                <StageBadge stage={entry.task.stage} />
              </Detail>
              <Detail term={repository.projects.length === 1 ? 'Project' : 'Projects'}>
                {repository.projects.join(', ')}
              </Detail>
              {terminals ? (
                <TaskTerminalsDetail repository={repository} number={entry.task.number} />
              ) : null}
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
                        className="flex items-center gap-1.5 rounded-component text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <GitPullRequest className="size-3.5" aria-hidden />
                        <span className="tabular-nums">#{pullRequest.number}</span>
                        <span className="type-hint rounded-component border border-border px-1.5 text-status-foreground">
                          {pullRequest.state.toLowerCase()}
                        </span>
                      </button>
                    ))}
                  </span>
                </Detail>
              )}
              {entry.task.branches.length === 0 ? null : (
                <Detail term={entry.task.branches.length === 1 ? 'Branch' : 'Branches'}>
                  <span className="flex flex-col gap-1">
                    {entry.task.branches.map((branch) => (
                      <span key={branch} className="flex items-start gap-1.5">
                        <GitBranch className="mt-1 size-3.5 shrink-0" aria-hidden />
                        <span className="font-mono break-all">{branch}</span>
                      </span>
                    ))}
                  </span>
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
          <DialogFooter className="shrink-0 flex-row items-center justify-between border-t border-separator px-4 py-2.5 sm:justify-between md:px-6">
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Previous task"
                disabled={previous === undefined}
                onClick={() => previous && step(previous, index - 2 < 0)}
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
                onClick={() => next && step(next, tasks[index + 2] === undefined)}
              >
                <ChevronRight aria-hidden />
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => openLink(entry.task.url)}>
                <span className="max-sm:sr-only">Open on GitHub</span>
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
