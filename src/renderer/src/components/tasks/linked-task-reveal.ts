import { useEffect } from 'react'
import { notify } from '@/state/notification-store'
import type { BoardRepository } from '@/state/task-board-sync'
import { useTaskBoardStore } from '@/state/task-board-store'
import {
  awaitNextRead,
  clearReveal,
  dropTaskLinks,
  useTaskTerminalLinkStore
} from '@/state/task-terminal-link-store'
import { revealHolds, revealStep } from '@/state/task-terminal-links'
import { isTerminalLive } from '@/components/terminal/terminal-tab-controllers'
import { currentTerminalGeneration } from '@/state/terminal-workspace'
import { inTaskScope, taskKey, type TaskScope } from './visible-tasks'

/**
 * Opens the task a terminal's Open Linked Task asked for, once a board read completed since then
 * confirms it for the same account, making it visible first (scope, filter, Done). It never opens
 * another account's or another workspace's task, nor one from an earlier or cached read. A read
 * that fails ends the request (task-terminal-link-store), so it never opens later. A task not among
 * the active ones read is looked for once among completed tasks, Done shown for it.
 *
 * `open` selects the task by the confirmed repository it was found in: the board's laid-out order
 * from before the scope, filter or Done changed doesn't hold it yet.
 */
export function useLinkedTaskReveal(
  verified: boolean,
  repositories: readonly BoardRepository[],
  scope: TaskScope,
  open: (repository: BoardRepository, key: string) => void
): void {
  const reveal = useTaskTerminalLinkStore((state) => state.reveal)
  const confirmedReads = useTaskTerminalLinkStore((state) => state.confirmedReads)
  useEffect(() => {
    if (reveal === null) return
    if (!verified || confirmedReads <= reveal.afterRead) return
    const { links } = useTaskTerminalLinkStore.getState()
    if (
      reveal.generation !== currentTerminalGeneration() ||
      !revealHolds(reveal, links) ||
      !isTerminalLive(reveal.terminalId)
    ) {
      clearReveal()
      return
    }
    const board = useTaskBoardStore.getState()
    const step = revealStep(reveal, repositories, board)
    if (step.kind === 'show-done') {
      awaitNextRead(reveal, true)
      board.setHideDone(false)
      return
    }
    if (step.kind === 'wait') {
      awaitNextRead(reveal, reveal.doneAsked)
      return
    }
    clearReveal()
    if (step.kind === 'revoked') {
      dropTaskLinks(reveal.task)
      notify({
        severity: 'warning',
        title: 'The linked task isn’t available',
        body: 'The signed-in GitHub account or the workspace no longer shows it, so its terminal links were removed.'
      })
      return
    }
    if (step.kind === 'unconfirmed') {
      notify({
        severity: 'warning',
        title: 'The linked task couldn’t be confirmed',
        body: 'Refresh the tasks to try again.'
      })
      return
    }
    if (step.kind === 'not-read') {
      notify({
        severity: 'info',
        title: 'The linked task isn’t on the board',
        body: 'It is beyond the tasks the board reads for its stage. The link is kept.'
      })
      return
    }
    const repository = repositories.find((each) => each.id === step.repository)
    if (repository === undefined) return
    if (!inTaskScope(repository, scope)) board.setScope({ kind: 'repository', id: step.repository })
    if (board.query !== '') board.setQuery('')
    if (step.stage === 'DONE' && board.hideDone) board.setHideDone(false)
    open(repository, taskKey(step.repository, reveal.task.number))
  }, [reveal, confirmedReads, verified, repositories, scope, open])
}
