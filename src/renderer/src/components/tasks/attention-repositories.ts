import type { AttentionView } from '../../../../shared/github-attention-api'
import { trackedIn } from '../../../../shared/tracked-repositories'

/**
 * The repositories Attention knows for the signed-in accounts, as Add project takes them
 * (`owner/repo`, or `host/owner/repo` on a ghe.com tenant), each once, in name order: those tracked,
 * those of the listed pull requests and issues, and the workspace's.
 */
export function attentionRepositories(view: AttentionView): string[] {
  if (view.status !== 'ready') return []
  const names = new Map<string, string>()
  const add = (name: string): void => {
    names.set(name.toLowerCase(), names.get(name.toLowerCase()) ?? name)
  }
  for (const { account, incoming, items } of view.sources) {
    const host = account.host === 'github.com' ? '' : `${account.host}/`
    for (const { repository } of trackedIn(incoming)) add(`${host}${repository}`)
    for (const { repository } of items) add(`${host}${repository}`)
  }
  for (const each of view.workspaceRepositories)
    add(each.startsWith('github.com/') ? each.slice('github.com/'.length) : each)
  return [...names.values()].toSorted((a, b) => a.localeCompare(b))
}
