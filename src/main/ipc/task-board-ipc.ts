import { projectRepositories } from '../../shared/project-repositories'
import { TASK_BOARD_CHANNELS } from '../../shared/task-board-api'
import { worktreeStore } from '../git/worktree-store'
import { trackedTaskSources } from '../github/attention-store'
import { pinnedChecked, readTaskBoard } from '../tasks/task-board'
import { handleTrusted } from './trusted-ipc'
import { worktreesListed } from './worktree-ipc'

export function registerTaskBoardIpc(): void {
  // The folders come from the open workspace, never from the renderer.
  handleTrusted(TASK_BOARD_CHANNELS.read, async () => {
    await worktreesListed()
    const folders = worktreeStore.view().flatMap((project) => {
      const repositories = projectRepositories(project).map((repository) => repository.folder)
      return repositories.length > 0 ? repositories : [project.folder]
    })
    const pins = await trackedTaskSources()
    const board = await readTaskBoard(folders, pins)
    // Accounts may have changed while it read: a pinned repository shows only for its own.
    return pins.length === 0 ? board : pinnedChecked(board, await trackedTaskSources())
  })
}
