import { useDependabotView } from '@/state/dependabot-store'
import { useAttentionView, useGitHubAttentionStore } from '@/state/github-attention-store'
import { AttentionQueue } from './AttentionQueue'
import { ManageRepositoriesView } from './ManageRepositoriesView'
import { RepositoriesView } from './RepositoriesView'

/**
 * The GitHub view's main area: Attention or Repositories, as chosen in its side panel, or Manage
 * repositories over either until Back. The view's
 * accounts and queue are read while either shows, the side panel hidden or not; leaving one
 * unmounts it.
 */
export function GitHubMain(): React.JSX.Element {
  useAttentionView()
  useDependabotView()
  const destination = useGitHubAttentionStore((state) => state.destination)
  const managing = useGitHubAttentionStore((state) => state.managing)
  if (managing) return <ManageRepositoriesView />
  return destination === 'repositories' ? <RepositoriesView /> : <AttentionQueue />
}
