import { useDependabotView } from '@/state/dependabot-store'
import { useAttentionView, useGitHubAttentionStore } from '@/state/github-attention-store'
import { AttentionQueue } from './AttentionQueue'
import { RepositoriesView } from './RepositoriesView'

/**
 * The GitHub view's main area: Attention or Repositories, as chosen in its side panel. The view's
 * accounts and queue are read while either shows, the side panel hidden or not; leaving one
 * unmounts it.
 */
export function GitHubMain(): React.JSX.Element {
  useAttentionView()
  useDependabotView()
  const destination = useGitHubAttentionStore((state) => state.destination)
  return destination === 'repositories' ? <RepositoriesView /> : <AttentionQueue />
}
