import type { AttentionView, GitHubAccount } from '../../../shared/github-attention-api'

/** What a terminal is linked to in the GitHub view: a pull request, an issue, or a repository's alerts. */
export type GitHubSubject =
  | {
      kind: 'pull-request' | 'issue'
      /** `host/owner/repo#number`: Incoming and Created by me name an issue alike. */
      key: string
      /** GitHub's id, where the row has one: a reused name is another item. */
      id: string | null
    }
  /** `owner/repo` on the account's host. */
  | { kind: 'security'; repository: string }

/** A subject as an account gh confirmed lists it. */
export type GitHubTarget = { account: GitHubAccount; subject: GitHubSubject }

/** A live terminal (its PTY) tied to a target, in the workspace whose terminals are of `generation`. */
export type GitHubTerminalLink = GitHubTarget & { terminalId: string; generation: number }

const sameAccount = (a: GitHubAccount, b: GitHubAccount): boolean =>
  a.host === b.host && a.login === b.login

/** Names are told apart without case; ids, where both sides have one, must be the same. */
function sameSubject(a: GitHubSubject, b: GitHubSubject): boolean {
  if (a.kind === 'security' || b.kind === 'security')
    return (
      a.kind === 'security' &&
      b.kind === 'security' &&
      a.repository.toLowerCase() === b.repository.toLowerCase()
    )
  return (
    a.kind === b.kind &&
    a.key.toLowerCase() === b.key.toLowerCase() &&
    (a.id === null || b.id === null || a.id === b.id)
  )
}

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

/** Whether a view confirms the account now: only then is anything linked for it shown or made. */
export const accountConfirmed = (view: AttentionView | null, account: GitHubAccount): boolean =>
  view?.status === 'ready' && view.sources.some((source) => sameAccount(source.account, account))
