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
  return (
    <>
      {managing ? <ManageRepositoriesView /> : null}
      {/* Kept as it was under Manage repositories, out of sight and reach: a brief, the
          Repositories opening and their reads go on, and Back shows them unchanged. */}
      <div className={managing ? 'hidden' : 'contents'}>
        {destination === 'repositories' ? <RepositoriesView /> : <AttentionQueue />}
      </div>
    </>
  )
}
