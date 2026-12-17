import type { ItemFilter, QueueScope } from './github-attention'
import type { AttentionItem } from './github-attention-api'

/** Which part of the queue to brief: the visible Needs you items of this scope, filter and search. */
export type BriefSelection = { scope: QueueScope; filter: ItemFilter; query: string }

/** A brief asked for by a window. */
export type BriefRequest = BriefSelection & {
  /**
   * `briefBasis` of what the window shows for them: main refuses a preview of any other queue, and
   * sends nothing it didn't show.
   */
  basis: string
}

/**
 * One item exactly as the agent gets it, after links, tokens and long text were taken out. The
 * agent sees `ref`, never the key; it cites items by `ref`.
 */
export type BriefItem = Pick<AttentionItem, 'key' | 'kind' | 'repository' | 'number' | 'reason'> & {
  ref: string
  title: string
  /** The latest activity's day, `YYYY-MM-DD`. */
  activityOn: string
  /** The reply the row quotes, cut short; null when there is none. */
  quote: { author: string; text: string } | null
}

/** What would be sent, and to which agent: shown for the user to confirm. Nothing is sent yet. */
export type BriefPreview = {
  /** Names the snapshot main keeps for this window: used once, and only for it. */
  previewId: string
  /** The chat agent from Settings, by name, and its model and effort; empty means its default. */
  provider: string
  model: string
  effort: string
  items: BriefItem[]
  /** Visible Needs you items past the brief's limit: they are not sent. */
  omitted: number
  /** Visible Needs you issues the latest read didn't confirm: they are never sent. */
  unconfirmed: number
  /**
   * Visible Needs you items read before ids were kept, while ignore or hide rules exist that
   * can't be checked for them: never sent until a refresh reads their ids.
   */
  unresolved: number
  /** The oldest time any of the briefed items' pull requests or issues were read. */
  readAt: string
  /** Names the queue the snapshot was taken of (see `briefBasis`): the one the window showed. */
  basis: string
}

export type BriefPreviewResult =
  | { status: 'ready'; preview: BriefPreview }
  /** Nothing visible needs the user. */
  | { status: 'empty' }
  /** No confirmed gh account, or the queue couldn't be read. */
  | { status: 'unavailable'; message: string }
  /** The queue main read isn't the one the window shows: another account, read or items. Nothing is shown. */
  | { status: 'changed' }

/** One finding of the brief: plain text and the queue items it is about. */
export type BriefPoint = {
  text: string
  /** Keys of items in the snapshot; nothing else is ever cited. */
  sources: string[]
}

export type BriefResult =
  | { status: 'done'; points: BriefPoint[] }
  | { status: 'cancelled' }
  /** The preview was used, replaced or cancelled, or the account, queue or chat agent changed: nothing was sent. */
  | { status: 'changed' }
  | { status: 'failed'; message: string }

export const GITHUB_BRIEF_CHANNELS = {
  preview: 'github-brief:preview',
  run: 'github-brief:run',
  cancel: 'github-brief:cancel'
} as const

export type GitHubBriefApi = {
  /**
   * What a brief of the visible Needs you items would send, from the queue main read for the
   * accounts gh confirms now; starts no agent and sends nothing. Replaces this window's last preview.
   */
  previewAttentionBrief: (request: BriefRequest) => Promise<BriefPreviewResult>
  /**
   * Sends this window's preview, exactly as shown, to the chat agent in a tool-free one-turn
   * session; refused when anything it was taken from has changed.
   */
  runAttentionBrief: (previewId: string) => Promise<BriefResult>
  /** Stops this window's brief, and drops its preview. */
  cancelAttentionBrief: () => Promise<void>
}
