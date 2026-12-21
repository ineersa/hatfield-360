import type { DependabotSource } from '../../../shared/dependabot-api'
import type { AttentionView, GitHubAccount } from '../../../shared/github-attention-api'

/**
 * What a terminal is linked to in the GitHub view: a pull request, an issue, or a repository's
 * alerts. Each is GitHub's id for it, which a rename or a reused name doesn't change; a row read
 * without one can be launched for, but nothing is linked to it.
 */
export type GitHubSubject =
  | {
      kind: 'pull-request' | 'issue'
      /** `host/owner/repo#number`. */
      key: string
      id: string | null
    }
  /** `owner/repo` on the account's host. */
  | { kind: 'security'; repository: string; id: string | null }

/** A subject as an account gh confirmed lists it. */
export type GitHubTarget = { account: GitHubAccount; subject: GitHubSubject }

/** A live terminal (its PTY) tied to a target, in the workspace whose terminals are of `generation`. */
export type GitHubTerminalLink = GitHubTarget & { terminalId: string; generation: number }

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

/** The same item only by GitHub's id, on both sides: a name proves nothing, and no id matches none. */
const sameSubject = (a: GitHubSubject, b: GitHubSubject): boolean =>
  a.kind === b.kind && a.id !== null && a.id === b.id

/** Whether anything can be linked to the subject: only what GitHub's id names. */
export const linkable = (subject: GitHubSubject): boolean => subject.id !== null

export const sameTarget = (a: GitHubTarget, b: GitHubTarget): boolean =>
  sameAccount(a.account, b.account) && sameSubject(a.subject, b.subject)

/** The links with the terminal tied to the target too; a terminal may work on several. */
export function linkTerminal(
  links: readonly GitHubTerminalLink[],
  link: GitHubTerminalLink
): GitHubTerminalLink[] {
  const linked = links.some(
    (each) =>
      each.terminalId === link.terminalId &&
      each.generation === link.generation &&
      sameTarget(each, link)
  )
  return linked ? [...links] : [...links, link]
}

/**
 * What a view of the accounts gh confirms leaves: nothing once gh is gone or signed out, nothing
 * of an account it no longer confirms, and no repository's alerts after its tracking stopped. A
 * failed read, or no read (the view closed), confirms nothing either way, and drops nothing.
 */
export function linksAfterView<T extends GitHubTarget>(
  links: readonly T[],
  view: AttentionView | null
): T[] {
  if (view === null || view.status === 'failed') return [...links]
  if (view.status !== 'ready') return []
  return links.filter((link) => {
    const source = view.sources.find((each) => sameAccount(each.account, link.account))
    if (source === undefined) return false
    const { subject } = link
    return (
      subject.kind !== 'security' ||
      !source.incoming.stopped.some(
        (name) => name.toLowerCase() === subject.repository.toLowerCase()
      )
    )
  })
}

/**
 * What a read of the alerts leaves: none of a repository's whose alerts GitHub refused to the
 * account, by its name or id. A repository not read, or not available for now, drops nothing.
 */
export function linksAfterAlerts<T extends GitHubTarget>(
  links: readonly T[],
  sources: readonly DependabotSource[]
): T[] {
  return links.filter((link) => {
    const { subject } = link
    if (subject.kind !== 'security') return true
    const source = sources.find((each) => sameAccount(each.account, link.account))
    return !(
      source?.repositories.some(
        (each) =>
          each.coverage === 'no-access' &&
          (each.repository.toLowerCase() === subject.repository.toLowerCase() ||
            (each.id !== null && each.id === subject.id))
      ) ?? false
    )
  })
}

/** Whether a view confirms the account now: only then is anything linked for it shown or made. */
export const accountConfirmed = (view: AttentionView | null, account: GitHubAccount): boolean =>
  view?.status === 'ready' && view.sources.some((source) => sameAccount(source.account, account))

type AttentionSubject = Extract<GitHubSubject, { kind: 'pull-request' | 'issue' }>

/** One-shot return context from clicking Open linked terminal on an expanded Attention row. */
export type LinkedAttentionReturn = {
  account: GitHubAccount
  subject: AttentionSubject
  terminalId: string
  generation: number
}

/**
 * Resolves a linked-terminal return to the matching visible Attention row key only when the same
 * account is confirmed now, the terminal is still live and linked in this workspace, and the same
 * item (by GitHub id) is currently visible in the Attention queue.
 */
export function matchingLinkedReturn(
  pending: LinkedAttentionReturn | null,
  view: AttentionView | null,
  links: readonly GitHubTerminalLink[],
  visible: readonly {
    account: GitHubAccount
    item: { kind: 'pull-request' | 'issue'; key: string; id: string | null }
  }[],
  generation: number | undefined,
  isLive: (terminalId: string) => boolean
): string | null {
  if (pending === null || generation === undefined || pending.generation !== generation) return null
  if (!accountConfirmed(view, pending.account) || !isLive(pending.terminalId)) return null
  const stillLinked = links.some(
    (link) =>
      link.generation === generation &&
      link.terminalId === pending.terminalId &&
      sameTarget(link, pending)
  )
  if (!stillLinked) return null
  const entry = visible.find(
    (each) =>
      sameAccount(each.account, pending.account) &&
      each.item.kind === pending.subject.kind &&
      each.item.id !== null &&
      each.item.id === pending.subject.id
  )
  return entry?.item.key ?? null
}
