import { useEffect } from 'react'
import { notify } from '@/state/notification-store'
import type { BoardRepository } from '@/state/task-board-sync'
import { useTaskBoardStore } from '@/state/task-board-store'
import {
  clearReveal,
  dropTaskLinks,
  useTaskTerminalLinkStore
} from '@/state/task-terminal-link-store'
import { linkedTaskPlace } from '@/state/task-terminal-links'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import { inTaskScope, taskKey, type TaskScope } from './visible-tasks'

/**
 * Opens the task a terminal's Open Linked Task asked for, once the board's read since then confirms
 * it for the same account, making it visible first (scope, filter, Done). It never opens another
 * account's or another workspace's task, nor one from an earlier read.
 */
export function useLinkedTaskReveal(
  verified: boolean,
  repositories: readonly BoardRepository[],
  scope: TaskScope,
  open: (key: string) => void
): void {
  const reveal = useTaskTerminalLinkStore((state) => state.reveal)
  useEffect(() => {
    if (reveal === null || !verified) return
    if (reveal.generation !== currentTerminalGeneration()) {
      clearReveal()
      return
    }
    const place = linkedTaskPlace(reveal.task, repositories, reveal.since)
    if (place.kind === 'waiting') return
    clearReveal()
    if (place.kind === 'revoked') {
      dropTaskLinks(reveal.task)
      notify({
        severity: 'warning',
        title: 'The linked task isn’t available',
        body: 'The signed-in GitHub account or the workspace no longer shows it, so its terminal links were removed.'
      })
      return
    }
    if (place.kind === 'unconfirmed') {
      notify({
        severity: 'warning',
        title: 'The linked task couldn’t be confirmed',
        body: 'Refresh the tasks to try again.'
      })
      return
    }
    if (place.kind === 'not-read') {
      notify({
        severity: 'info',
        title: 'The linked task isn’t on the board',
        body: 'Only the most recently updated tasks of each stage are read. The link is kept.'
      })
      return
    }
    const board = useTaskBoardStore.getState()
    const repository = repositories.find((each) => each.id === place.repository)
    if (repository !== undefined && !inTaskScope(repository, scope))
      board.setScope({ kind: 'repository', id: place.repository })
    if (board.query !== '') board.setQuery('')
    if (place.stage === 'DONE' && board.hideDone) board.setHideDone(false)
    open(taskKey(place.repository, reveal.task.number))
  }, [reveal, verified, repositories, scope, open])
}
