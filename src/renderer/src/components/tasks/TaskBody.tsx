import { useEffect } from 'react'
import { NotificationMarkdown } from '@/components/notifications/NotificationMarkdown'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useTaskBoardStore } from '@/state/task-board-store'
import { type BoardRepository, detailsIdentity } from '@/state/task-board-sync'
import type { BoardTask } from './visible-tasks'

/**
 * A task's issue body, read when shown: as listed (account, field, stage and version), never the
 * body of the task shown before it.
 */
export function TaskBody({
  entry,
  repository
}: {
  entry: BoardTask
  repository: BoardRepository
}): React.JSX.Element {
  const identity = detailsIdentity(repository, entry.task)
  const details = useTaskBoardStore((state) =>
    identity === null ? undefined : state.details[identity]
  )
  const readDetails = useTaskBoardStore((state) => state.readDetails)
  // A board read hands new objects for the same task: readDetails reads only an identity not held.
  useEffect(() => readDetails(repository, entry.task), [repository, entry.task, readDetails])
  if (details === undefined || details.status === 'reading')
    return (
      <p className="type-hint flex items-center gap-2" role="status">
        <Spinner aria-hidden />
        Reading the issue…
      </p>
    )
  if (details.status !== 'read')
    return (
      <div className="flex flex-col items-start gap-2" role="status">
        <p
          className={
            details.status === 'failed' ? 'type-description text-error' : 'type-description'
          }
        >
          The issue couldn’t be read. {details.message}
        </p>
        {details.status === 'failed' ? (
          <Button variant="outline" size="sm" onClick={() => readDetails(repository, entry.task)}>
            Try again
          </Button>
        ) : null}
      </div>
    )
  return details.body.trim() === '' ? (
    <p className="type-description">The issue has no description.</p>
  ) : (
    <NotificationMarkdown text={details.body} />
  )
}
