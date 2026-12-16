import { WORKFLOW_STAGES, type WorkflowStage } from '../../../shared/task-board-api'
import type { BoardRepository } from './task-board-sync'

/** A task as the board confirmed it: its repository, the GitHub account that read it, and its issue. */
export type TaskRef = { repository: string; viewer: string; number: number }

/** A live terminal (its PTY) the user tied to a task, in the workspace whose terminals are of `generation`. */
export type TaskTerminalLink = TaskRef & { terminalId: string; generation: number }

/** Issue numbers repeat across repositories and accounts: a task is all three. */
export const sameTask = (a: TaskRef, b: TaskRef): boolean =>
  a.number === b.number &&
  a.repository.toLowerCase() === b.repository.toLowerCase() &&
  a.viewer.toLowerCase() === b.viewer.toLowerCase()

/**
 * The links with `terminalId` tied to `task`. A terminal belongs to one task: one tied to another
 * moves only when the user asked to move it (`move`), else the links stay as they were.
 */
export function linkTerminal(
  links: readonly TaskTerminalLink[],
  link: TaskTerminalLink,
  move: boolean
): TaskTerminalLink[] | 'linked-elsewhere' {
  const current = links.find((each) => each.terminalId === link.terminalId)
  if (current !== undefined && sameTask(current, link) && current.generation === link.generation)
    return [...links]
  if (current !== undefined && !move) return 'linked-elsewhere'
  return [...links.filter((each) => each.terminalId !== link.terminalId), link]
}

/**
 * What the board read says of the task's account. `confirmed`: read just now by that account.
 * `unconfirmed`: nothing either way, as after a passing failure. `revoked`: the repository left the
 * board, another account read it, or it can no longer be read as a task workflow.
 */
export type TaskAccess = 'confirmed' | 'unconfirmed' | 'revoked'

export function taskAccess(task: TaskRef, repositories: readonly BoardRepository[]): TaskAccess {
  const repository = repositories.find(
    (each) => each.id.toLowerCase() === task.repository.toLowerCase()
  )
  if (repository === undefined) return 'revoked'
  const sameViewer =
    repository.viewer !== null && repository.viewer.toLowerCase() === task.viewer.toLowerCase()
  if (repository.status === 'listed')
    return !sameViewer ? 'revoked' : repository.stale === undefined ? 'confirmed' : 'unconfirmed'
  switch (repository.problem) {
    case 'unavailable':
    case 'failed':
    case 'no-gh':
      return repository.viewer !== null && !sameViewer ? 'revoked' : 'unconfirmed'
    default:
      return 'revoked'
  }
}

/** The links a confirmed board read leaves: none of a task it revoked. */
export const linksAfterRead = <T extends TaskRef>(
  links: readonly T[],
  repositories: readonly BoardRepository[]
): T[] => links.filter((link) => taskAccess(link, repositories) !== 'revoked')

/**
 * Where a linked task is on a board read that confirmed its account. `open`: read, with its
 * repository as the board names it. `not-read`: not among the tasks read (beyond a stage's limit,
 * or completed tasks not loaded). `unconfirmed` and `revoked` as `taskAccess` says.
 */
export type LinkedTaskPlace =
  | { kind: 'open'; repository: string; stage: WorkflowStage }
  | { kind: 'not-read' }
  | { kind: 'unconfirmed' }
  | { kind: 'revoked' }

export function linkedTaskPlace(
  task: TaskRef,
  repositories: readonly BoardRepository[]
): LinkedTaskPlace {
  const access = taskAccess(task, repositories)
  if (access !== 'confirmed') return { kind: access }
  const repository = repositories.find(
    (each) => each.id.toLowerCase() === task.repository.toLowerCase()
  )
  if (repository?.status !== 'listed') return { kind: 'unconfirmed' }
  for (const stage of WORKFLOW_STAGES) {
    if (repository.stages[stage].tasks.some((each) => each.number === task.number))
      return { kind: 'open', repository: repository.id, stage }
  }
  return { kind: 'not-read' }
}

/**
 * Open Linked Task, from one terminal's link: it opens the task only after a board read confirmed
 * since it was asked (`confirmedReads` beyond `afterRead`), never from an earlier or cached read.
 */
export type TaskReveal = {
  task: TaskRef
  terminalId: string
  generation: number
  afterRead: number
}

/** A reveal stands only while the very link it came from does: same terminal, task and workspace. */
export const revealHolds = (reveal: TaskReveal, links: readonly TaskTerminalLink[]): boolean =>
  links.some(
    (link) =>
      link.terminalId === reveal.terminalId &&
      link.generation === reveal.generation &&
      sameTask(link, reveal.task)
  )
