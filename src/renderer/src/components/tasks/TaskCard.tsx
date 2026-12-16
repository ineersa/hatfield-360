import { GitPullRequest } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import { TaskTerminalJump } from './TaskTerminals'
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
    // The terminal jump sits beside the button that opens the task, never inside it.
    <div className="flex flex-col rounded-component border border-border bg-island">
      <button
        type="button"
        data-task-key={entry.key}
        aria-label={`${task.title}, ${repositoryName} #${task.number}`}
        onClick={() => onOpen(entry.key)}
        className="flex w-full flex-col gap-2 rounded-component p-3 text-left transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="type-hint flex w-full items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{showProject ? repositoryName : null}</span>
          {task.closed ? <span>Closed</span> : null}
          <span className="shrink-0 tabular-nums">#{task.number}</span>
        </span>
        <span className="type-section-title line-clamp-3 text-foreground">{task.title}</span>
        {task.excerpt === '' ? null : (
          <span className="type-description line-clamp-3">{task.excerpt}</span>
        )}
        <span
          className={cn(
            'type-hint flex w-full items-center gap-2 border-t border-separator pt-2',
            pullRequest === undefined && 'justify-end'
          )}
        >
          {pullRequest === undefined ? null : (
            <span className="flex min-w-0 flex-1 items-center gap-1 text-link">
              <GitPullRequest className="size-3.5 shrink-0" aria-hidden />#{pullRequest.number}
            </span>
          )}
          <span className="shrink-0">{agoText(Date.parse(task.updatedAt))}</span>
          {task.assignees.slice(0, 2).map((login) => (
            <span
              key={login}
              title={login}
              aria-label={`Assigned to ${login}`}
              className="flex size-small-icon-button shrink-0 items-center justify-center rounded-full bg-button text-button-foreground"
            >
              {initials(login)}
            </span>
          ))}
        </span>
      </button>
      <TaskTerminalJump entry={entry} />
    </div>
  )
}
