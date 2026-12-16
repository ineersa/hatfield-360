import { projectRepositories } from '../../shared/project-repositories'
import { TASK_BOARD_CHANNELS, type TaskBoardRequest } from '../../shared/task-board-api'
import { worktreeStore } from '../git/worktree-store'
import { trackedTaskSources } from '../github/attention-store'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import {
  forgetTaskBoard,
  readCheckedTaskBoard,
  readTaskDetails,
  type TaskSources
} from '../tasks/task-board'
import { isPlainObject } from '../../shared/plain-object'
import { handleTrusted } from './trusted-ipc'
import { worktreesListed } from './worktree-ipc'

/** The folders whose settings name task repositories, and the pins held: main's, never the renderer's. */
export const taskSources: TaskSources = async () => {
  await worktreesListed()
  const folders = worktreeStore.view().flatMap((project) => {
    const repositories = projectRepositories(project).map((repository) => repository.folder)
    return repositories.length > 0 ? repositories : [project.folder]
  })
  return { folders, pins: await trackedTaskSources() }
}

export function registerTaskBoardIpc(): void {
  onFeatureOff('tasks', forgetTaskBoard)
  handleTrusted(TASK_BOARD_CHANNELS.read, (_event, request) =>
    whileFeatureOn('tasks', () => readBoard(request))
  )
  handleTrusted(TASK_BOARD_CHANNELS.details, (_event, request) =>
    whileFeatureOn('tasks', async () => {
      try {
        return await readTaskDetails(request, taskSources)
      } catch {
        // What failed could quote anything it read: the answer is in the app's words.
        return { status: 'failed', message: 'The issue couldn’t be read.' }
      }
    })
  )
}

function readBoard(request: unknown): ReturnType<typeof readCheckedTaskBoard> {
  if (
    !isPlainObject(request) ||
    typeof request['done'] !== 'boolean' ||
    (request['reread'] !== 'none' && request['reread'] !== 'expired' && request['reread'] !== 'all')
  )
    throw new Error('Invalid task board request.')
  const asked: TaskBoardRequest = { done: request['done'], reread: request['reread'] }
  // Every board read confirms each repository anew; only identical list reads are shared.
  return readCheckedTaskBoard(taskSources, asked)
}
