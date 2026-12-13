import { queueGroups, type QueueEntry, type QueueScope } from './github-attention'
import type { AttentionSource } from './github-attention-api'

/** The most items one brief covers: the most pressing first, the rest are named as left out. */
export const BRIEF_ITEM_LIMIT = 20

/**
 * The items a brief covers: those the queue shows under Needs you for this scope and search, after
 * triage, most pressing first. Waiting, quiet and set-aside items are never briefed.
 */
export function briefEntries(
  sources: readonly AttentionSource[],
  scope: QueueScope,
  query: string,
  workspaceRepositories: readonly string[],
  now: number
): { entries: QueueEntry[]; omitted: number } {
  const needsYou = queueGroups(sources, scope, query, workspaceRepositories, now)['needs-you']
  return {
    entries: needsYou.slice(0, BRIEF_ITEM_LIMIT),
    omitted: Math.max(0, needsYou.length - BRIEF_ITEM_LIMIT)
  }
}

/**
 * Names what a brief was taken of: the accounts and when they were read, and each briefed item's
 * reason and latest activity. A brief whose basis differs from the queue's now is out of date.
 */
export function briefBasis(
  sources: readonly AttentionSource[],
  entries: readonly QueueEntry[]
): string {
  return JSON.stringify([
    sources.map(({ account, syncedAt }) => [account.host, account.login, syncedAt]),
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
