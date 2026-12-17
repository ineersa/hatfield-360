import { counted, queueGroups, type QueueEntry, unresolvedItem } from './github-attention'
import type { AttentionItem, AttentionSource } from './github-attention-api'
import type { AgentProfile } from './agent-api'
import type { BriefSelection } from './github-brief-api'
import type { ChatProvider, Settings } from './settings-api'

/** The most items one brief covers: the most pressing first, the rest are named as left out. */
export const BRIEF_ITEM_LIMIT = 20

/** An item a brief may cover: an issue the latest read didn't confirm, or that may be a task, never is. */
const briefable = (item: AttentionItem): boolean =>
  counted(item) && (item.kind !== 'issue' || item.workflow === 'none')

/**
 * The items a brief covers: those the queue shows under Needs you for this scope, filter and
 * search, after triage, most pressing first, without unconfirmed issues (`unconfirmed` counts
 * them) or items the account's ignore and hide rules can't be checked for (`unresolved`), capped
 * (`omitted` counts the rest). Waiting, quiet, uncertain and set-aside items are never briefed.
 */
export function briefEntries(
  sources: readonly AttentionSource[],
  { scope, filter, query }: BriefSelection,
  workspaceRepositories: readonly string[],
  now: number
): { entries: QueueEntry[]; omitted: number; unconfirmed: number; unresolved: number } {
  const needsYou = queueGroups(sources, scope, filter, query, workspaceRepositories, now)[
    'needs-you'
  ]
  const confirmed = needsYou.filter(({ item }) => briefable(item))
  // Rules that may leave an item out can't be checked without its id: it isn't sent.
  const briefed = confirmed.filter(({ item, account }) => {
    const source = sources.find((each) => each.account === account)
    return source !== undefined && !unresolvedItem(source, item)
  })
  return {
    entries: briefed.slice(0, BRIEF_ITEM_LIMIT),
    omitted: Math.max(0, briefed.length - BRIEF_ITEM_LIMIT),
    unconfirmed: needsYou.length - confirmed.length,
    unresolved: confirmed.length - briefed.length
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

/**
 * The chat agent a brief would run on, as Settings have it: the selected provider, its switch, its
 * launch profile and its chat model and effort. Nothing of the other provider is part of it.
 */
export type BriefAgentSelection = {
  provider: ChatProvider
  enabled: boolean
  profile: AgentProfile
  model: string
  effort: string
}

export function briefAgentOf(values: Settings): BriefAgentSelection {
  const provider = values['chat.provider']
  const hatfield = provider === 'hatfield'
  return {
    provider,
    enabled: values[`agents.${provider}.enabled`],
    profile: values[`agents.${provider}`],
    model: hatfield ? values['chat.hatfield.model'] : values['chat.model'],
    effort: hatfield ? values['chat.hatfield.effort'] : values['chat.effort']
  }
}

const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((each, index) => each === b[index])

/**
 * Whether two profiles start the same program the same way, their variables by content in any
 * order; compared in place, never copied into text.
 */
function sameProfile(a: AgentProfile, b: AgentProfile): boolean {
  const names = Object.keys(a.env)
  return (
    a.executable === b.executable &&
    sameStrings(a.args, b.args) &&
    names.length === Object.keys(b.env).length &&
    names.every((name) => Object.hasOwn(b.env, name) && a.env[name] === b.env[name])
  )
}

/** Whether a brief confirmed on `a` may still run on `b`: any change of the selected agent voids it. */
export const sameBriefAgent = (a: BriefAgentSelection, b: BriefAgentSelection): boolean =>
  a.provider === b.provider &&
  a.enabled === b.enabled &&
  a.model === b.model &&
  a.effort === b.effort &&
  sameProfile(a.profile, b.profile)
