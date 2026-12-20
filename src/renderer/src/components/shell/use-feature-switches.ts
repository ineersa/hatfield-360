import { useEffect } from 'react'
import { useDependabotStore } from '@/state/dependabot-store'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import { useGitHubBriefStore } from '@/state/github-brief-store'
import { forgetGitHubTerminalLinks } from '@/state/github-terminal-link-store'
import { useRepositoryHealthStore } from '@/state/repository-health-store'
import { useSettingsStore } from '@/state/settings-store'
import { useShellLayoutStore } from '@/state/shell-layout-store'
import { useTaskBoardStore } from '@/state/task-board-store'
import { useTaskHistoryStore } from '@/state/task-history-store'
import { forgetTaskLinks } from '@/state/task-terminal-link-store'
import { viewEnabled } from '../../../../shared/shell-layout-api'

const SWITCHED_VIEWS = ['tasks', 'github'] as const

/**
 * Everything the view held in this window goes, shown or not: each store closes first, so answers
 * to reads under way are dropped, then starts over as it was when the app opened.
 */
const CLEAR: Record<(typeof SWITCHED_VIEWS)[number], () => void> = {
  tasks: () => {
    // First, so the board starting over reads as no failure to a pending Open Linked Task.
    forgetTaskLinks()
    useTaskBoardStore.getState().close()
    useTaskHistoryStore.getState().forget()
    useTaskBoardStore.setState(useTaskBoardStore.getInitialState())
    useTaskHistoryStore.setState(useTaskHistoryStore.getInitialState())
  },
  github: () => {
    // First, so a launch still starting links nothing; the terminals keep running.
    forgetGitHubTerminalLinks()
    useGitHubBriefStore.getState().close()
    useGitHubAttentionStore.getState().close()
    useDependabotStore.getState().close()
    useRepositoryHealthStore.getState().close()
    useGitHubBriefStore.setState(useGitHubBriefStore.getInitialState())
    // The generation only ever grows: details read before never apply.
    useGitHubAttentionStore.setState({
      ...useGitHubAttentionStore.getInitialState(),
      generation: useGitHubAttentionStore.getState().generation + 1
    })
    useDependabotStore.setState(useDependabotStore.getInitialState())
    useRepositoryHealthStore.setState(useRepositoryHealthStore.getInitialState())
  }
}

/** Agents shows in place of a view Settings turned off, also one a saved layout restores later. */
function leaveViewsTurnedOff(): void {
  const { loaded, values } = useSettingsStore.getState()
  if (!loaded) return
  for (const view of SWITCHED_VIEWS)
    if (!viewEnabled(values, view)) useShellLayoutStore.getState().leaveView(view)
}

/**
 * Follows the Tasks and GitHub switches in Settings: a view turned off is left and what it held is
 * cleared. Turned back on, nothing changes until the user opens it.
 */
export function useFeatureSwitches(): void {
  useEffect(() => {
    const unfollowSettings = useSettingsStore.subscribe((state, previous) => {
      if (!state.loaded) return
      for (const view of SWITCHED_VIEWS)
        if (
          !viewEnabled(state.values, view) &&
          (!previous.loaded || viewEnabled(previous.values, view))
        )
          CLEAR[view]()
      leaveViewsTurnedOff()
    })
    const unfollowLayout = useShellLayoutStore.subscribe(leaveViewsTurnedOff)
    leaveViewsTurnedOff()
    return () => {
      unfollowSettings()
      unfollowLayout()
    }
  }, [])
}
