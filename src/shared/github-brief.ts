import { counted, queueGroups, type QueueEntry } from './github-attention'
import type { AttentionItem, AttentionSource } from './github-attention-api'
import type { BriefSelection } from './github-brief-api'

/** The most items one brief covers: the most pressing first, the rest are named as left out. */
export const BRIEF_ITEM_LIMIT = 20

/** An item a brief may cover: an issue the latest read didn't confirm, or that may be a task, never is. */
const briefable = (item: AttentionItem): boolean =>
  counted(item) && (item.kind !== 'issue' || item.workflow === 'none')

/**
 * The items a brief covers: those the queue shows under Needs you for this scope, filter and
 * search, after triage, most pressing first, without unconfirmed issues (`unconfirmed` counts
 * them), capped (`omitted` counts the rest). Waiting, quiet, uncertain and set-aside items are never
 * briefed.
 */
export function briefEntries(
  sources: readonly AttentionSource[],
  { scope, filter, query }: BriefSelection,
  workspaceRepositories: readonly string[],
  now: number
): { entries: QueueEntry[]; omitted: number; unconfirmed: number } {
  const needsYou = queueGroups(sources, scope, filter, query, workspaceRepositories, now)[
    'needs-you'
  ]
  const briefed = needsYou.filter(({ item }) => briefable(item))
  return {
    entries: briefed.slice(0, BRIEF_ITEM_LIMIT),
    omitted: Math.max(0, briefed.length - BRIEF_ITEM_LIMIT),
    unconfirmed: needsYou.length - briefed.length
  }
}

/**
 * Names what a brief was taken of: the accounts and when their pull requests and issues were read,
 * and each briefed item's reason and latest activity. A brief whose basis differs from the queue's
 * now is out of date.
 */
export function briefBasis(
  sources: readonly AttentionSource[],
  entries: readonly QueueEntry[]
): string {
  return JSON.stringify([
    sources.map(({ account, syncedAt, incoming }) => [
      account.host,
      account.login,
      syncedAt,
      incoming.syncedAt
    ]),
    entries.map(({ account, item }) => [
      account.host,
      account.login,
      item.key,
      item.reason,
      item.activityAt,
      item.quote?.id ?? null
    ])
  ])
}
