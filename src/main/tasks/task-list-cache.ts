import { createHash } from 'node:crypto'
import {
  type StageTasks,
  TASK_LIST_FRESH_MS,
  type TaskBoardRequest,
  type WorkflowStage
} from '../../shared/task-board-api'
import type { TaskWorkflowSource, WorkflowField } from './task-workflow'

/** The board's two lists of a repository: the active stages, read always, and recent Done. */
export type ListPart = 'active' | 'done'

export type Reread = TaskBoardRequest['reread']

/**
 * What a read was confirmed against, all of which a reuse must match: the folder whose settings
 * named the repository, the configured source, the account an added project binds it to, and the signed-in
 * account, repository and workflow field GitHub confirmed.
 */
export type ListConfirmation = {
  root: string
  source: TaskWorkflowSource
  /** The account it was added to Tasks for, when only that names it. */
  addedViewer: string | null
  viewer: string
  field: WorkflowField
}

export const confirmationKey = (confirmation: ListConfirmation): string =>
  JSON.stringify([
    confirmation.root,
    confirmation.source.host,
    confirmation.source.owner.toLowerCase(),
    confirmation.source.repo.toLowerCase(),
    confirmation.source.field,
    confirmation.addedViewer,
    confirmation.viewer,
    confirmation.field.id,
    confirmation.field.name,
    confirmation.field.options.map((option) => [option.id, option.name])
  ])

/** A confirmation as the renderer holds it: equal for equal confirmations, revealing nothing. */
export const confirmationToken = (confirmation: ListConfirmation): string =>
  createHash('sha256').update(confirmationKey(confirmation)).digest('hex').slice(0, 32)

export type CachedList = {
  /** The confirmation it was read under (confirmationKey). */
  confirmation: string
  stages: Partial<Record<WorkflowStage, StageTasks>>
  /** When GitHub answered with it. */
  readAt: number
  /** The order its read began in: a read begun earlier never replaces it. */
  sequence: number
}

/** Read at `readAt`, within TASK_LIST_FRESH_MS of `now`: a clock gone back counts as expired. */
export const fresh = (readAt: number, now: number): boolean =>
  now - readAt >= 0 && now - readAt < TASK_LIST_FRESH_MS

/**
 * Whether a board read takes a list from the cache (`fresh`, or `expired` to show while it is
 * read again) or from GitHub (`read`): only a list read under the same confirmation is reused, and
 * a clock gone back counts as expired.
 */
export function listUse(
  entry: CachedList | undefined,
  confirmation: string,
  now: number,
  reread: Reread
): 'fresh' | 'expired' | 'read' {
  if (entry === undefined || entry.confirmation !== confirmation || reread === 'all') return 'read'
  if (fresh(entry.readAt, now)) return 'fresh'
  return reread === 'expired' ? 'read' : 'expired'
}

const slot = (repository: string, part: ListPart): string => `${repository.toLowerCase()} ${part}`

const repositoryOf = (key: string): string => key.slice(0, key.lastIndexOf(' '))

/**
 * The lists read for each repository, in memory only. A repository's lists go when its
 * confirmation fails or changes; reads begun before that, or before a newer read of the same list,
 * don't write theirs.
 */
export function taskListCache() {
  const lists = new Map<string, CachedList>()
  /** Bumped per repository whenever its lists are dropped. */
  const epochs = new Map<string, number>()
  /** Above every epoch handed out before the whole cache was last dropped. */
  let base = 0
  let sequence = 0
  const epochOf = (repository: string): number => base + (epochs.get(repository.toLowerCase()) ?? 0)
  const drop = (repository: string): void => {
    epochs.set(repository.toLowerCase(), (epochs.get(repository.toLowerCase()) ?? 0) + 1)
    lists.delete(slot(repository, 'active'))
    lists.delete(slot(repository, 'done'))
  }
  return {
    get: (repository: string, part: ListPart): CachedList | undefined =>
      lists.get(slot(repository, part)),
    /** How many times the repository's lists were dropped: a read under way serves only its own epoch. */
    epoch: epochOf,
    /** Marks a read's start: hand the ticket back to `store`. */
    begin: (repository: string): { sequence: number; epoch: number } => ({
      sequence: ++sequence,
      epoch: epochOf(repository)
    }),
    /** Keeps a read list unless its repository was dropped or a later read's list is kept. */
    store: (
      repository: string,
      part: ListPart,
      ticket: { sequence: number; epoch: number },
      list: Omit<CachedList, 'sequence'>
    ): boolean => {
      if (ticket.epoch !== epochOf(repository)) return false
      const kept = lists.get(slot(repository, part))
      if (kept !== undefined && kept.sequence > ticket.sequence) return false
      lists.set(slot(repository, part), { ...list, sequence: ticket.sequence })
      return true
    },
    /** Drops the repository's lists, and the writes of reads under way. */
    drop,
    /** Drops every list, and the writes of every read under way. */
    clear: (): void => {
      base += Math.max(0, ...epochs.values()) + 1
      epochs.clear()
      lists.clear()
    },
    /** Drops the repository's lists, and reads under way, when read under another confirmation. */
    keepOnly: (repository: string, confirmation: string): void => {
      const other = (['active', 'done'] as const).some(
        (part) =>
          lists.get(slot(repository, part))?.confirmation !== confirmation &&
          lists.has(slot(repository, part))
      )
      if (other) drop(repository)
    },
    /** Drops the lists of every repository but `repositories`: ones no folder or pin names now. */
    keepRepositories: (repositories: Iterable<string>): void => {
      const kept = new Set([...repositories].map((each) => each.toLowerCase()))
      // A Map visits entries deleted during the loop no more.
      for (const key of lists.keys()) if (!kept.has(repositoryOf(key))) drop(repositoryOf(key))
    }
  }
}
