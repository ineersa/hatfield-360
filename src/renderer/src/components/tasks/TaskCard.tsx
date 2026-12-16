import { GitPullRequest } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { TaskProjectMark } from './TaskProjectMark'
import { TaskTerminalJump } from './TaskTerminals'
import { TASK_STAGES } from './task-stages'
import type { BoardTask } from './visible-tasks'

/** The first letters of a login, for a small avatar that loads nothing. */
const initials = (login: string): string =>
  (login.match(/[a-z0-9]+/gi) ?? [login])
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join('')
    .toUpperCase()

/** A task on the board: opens its details on click or Enter. */
export function TaskCard({
  entry,
  repositoryName,
  showProject,
  onOpen
}: {
  entry: BoardTask
  repositoryName: string
  /** The project's name on the card; swimlanes already say it. */
  showProject: boolean
  onOpen: (key: string) => void
}): React.JSX.Element {
  const { task } = entry
  const [pullRequest] = task.pullRequests
  return (
    // The linked terminals' jump sits beside the button that opens the task, never inside it.
    <div className="flex flex-col gap-1">
      <button
        type="button"
        data-task-key={entry.key}
        aria-label={`${task.title}, ${repositoryName} #${task.number}`}
        onClick={() => onOpen(entry.key)}
        className={cn(
          'flex w-full flex-col gap-1.5 rounded-component border border-border bg-island px-3 py-2.5 text-left transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          TASK_STAGES[task.stage].edge
        )}
      >
        <span className="type-section-title line-clamp-3 break-words text-foreground">
          <span className="mr-1.5 text-status-foreground tabular-nums">#{task.number}</span>
          {task.title}
        </span>
        {task.excerpt === '' ? null : (
          <span className="type-description line-clamp-2 break-words text-status-foreground">
            {task.excerpt}
          </span>
        )}
        {/* The project, pull request and closed state wrap or shorten before the time and assignees do. */}
        <span className="type-hint grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 text-status-foreground">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {showProject ? (
              <TaskProjectMark
                repository={entry.repository}
                name={repositoryName}
                className="min-w-12 flex-1 basis-0"
              />
            ) : null}
            {pullRequest === undefined ? null : (
              <span className="flex shrink-0 items-center gap-1 text-link tabular-nums">
                <GitPullRequest className="size-3.5 shrink-0" aria-hidden />#{pullRequest.number}
                {task.pullRequests.length > 1 ? (
                  <span className="text-status-foreground">+{task.pullRequests.length - 1}</span>
                ) : null}
              </span>
            )}
            {task.closed ? (
              <span className="shrink-0 rounded-component border border-border px-1.5">Closed</span>
            ) : null}
          </span>
          <span className="flex items-center gap-1.5 self-end">
            <span className="tabular-nums">{agoText(Date.parse(task.updatedAt))}</span>
            {task.assignees.slice(0, 2).map((login) => (
              <span
                key={login}
                title={login}
                aria-label={`Assigned to ${login}`}
                className="flex size-small-icon-button shrink-0 items-center justify-center rounded-full bg-selection-inactive text-foreground"
              >
                {initials(login)}
              </span>
            ))}
          </span>
        </span>
      </button>
      <TaskTerminalJump entry={entry} />
    </div>
  )
}
