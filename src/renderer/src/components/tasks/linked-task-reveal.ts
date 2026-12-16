import { useEffect } from 'react'
import { notify } from '@/state/notification-store'
import type { BoardRepository } from '@/state/task-board-sync'
import { useTaskBoardStore } from '@/state/task-board-store'
import {
  clearReveal,
  dropTaskLinks,
  useTaskTerminalLinkStore
} from '@/state/task-terminal-link-store'
import { linkedTaskPlace, revealHolds } from '@/state/task-terminal-links'
import { isTerminalLive } from '@/components/terminal/terminal-tab-controllers'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import { inTaskScope, taskKey, type TaskScope } from './visible-tasks'

/**
 * Opens the task a terminal's Open Linked Task asked for, once a board read completed since then
 * confirms it for the same account, making it visible first (scope, filter, Done). It never opens
 * another account's or another workspace's task, nor one from an earlier or cached read. A read
 * that fails ends the request (task-terminal-link-store), so it never opens later.
 */
export function useLinkedTaskReveal(
  verified: boolean,
  repositories: readonly BoardRepository[],
  scope: TaskScope,
  open: (key: string) => void
): void {
  const reveal = useTaskTerminalLinkStore((state) => state.reveal)
  const confirmedReads = useTaskTerminalLinkStore((state) => state.confirmedReads)
  useEffect(() => {
    if (reveal === null) return
    if (!verified || confirmedReads <= reveal.afterRead) return
    clearReveal()
    const { links } = useTaskTerminalLinkStore.getState()
    if (
      reveal.generation !== currentTerminalGeneration() ||
      !revealHolds(reveal, links) ||
      !isTerminalLive(reveal.terminalId)
    )
      return
    const place = linkedTaskPlace(reveal.task, repositories)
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
        body: 'It is beyond the tasks read for its stage, or among completed tasks not loaded. The link is kept.'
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
  }, [reveal, confirmedReads, verified, repositories, scope, open])
}
