import { projectRepositories } from '../../shared/project-repositories'
import { TASK_BOARD_CHANNELS, type TaskBoardRequest } from '../../shared/task-board-api'
import { worktreeStore } from '../git/worktree-store'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import {
  forgetTaskBoard,
  readCheckedTaskBoard,
  readTaskDetails,
  type TaskSources
} from '../tasks/task-board'
import {
  addedTaskSources,
  addTaskProject,
  checkTaskProject,
  forgetTaskAccounts,
  removeTaskProject,
  restoreTaskProject
} from '../tasks/task-projects'
import { suggestTaskRepositories } from '../tasks/task-repository-suggestions'
import { isPlainObject } from '../../shared/plain-object'
import { handleTrusted } from './trusted-ipc'
import { worktreesListed } from './worktree-ipc'

/** The open workspace's folders that may name task repositories: main's, never the renderer's. */
async function workspaceFolders(): Promise<string[]> {
  await worktreesListed()
  return worktreeStore.view().flatMap((project) => {
    const repositories = projectRepositories(project).map((repository) => repository.folder)
    return repositories.length > 0 ? repositories : [project.folder]
  })
}

/** The folders whose settings name task repositories, and the projects added to Tasks. */
export const taskSources: TaskSources = async (accounts) => ({
  folders: await workspaceFolders(),
  ...(await addedTaskSources(accounts))
})

export function registerTaskBoardIpc(): void {
  onFeatureOff('tasks', forgetTaskBoard)
  onFeatureOff('tasks', forgetTaskAccounts)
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
  handleTrusted(TASK_BOARD_CHANNELS.suggestRepositories, () =>
    whileFeatureOn('tasks', suggestTaskRepositories)
  )
  // Local choices only: GitHub, its tracking and every project's settings stay as they are.
  handleTrusted(TASK_BOARD_CHANNELS.checkProject, (_event, request) =>
    whileFeatureOn('tasks', async () => checkTaskProject(request, await workspaceFolders()))
  )
  handleTrusted(TASK_BOARD_CHANNELS.addProject, (_event, request) =>
    whileFeatureOn('tasks', async () => addTaskProject(request, await workspaceFolders()))
  )
  handleTrusted(TASK_BOARD_CHANNELS.removeProject, (_event, request) =>
    whileFeatureOn('tasks', () => removeTaskProject(request))
  )
  handleTrusted(TASK_BOARD_CHANNELS.restoreProject, (_event, request) =>
    whileFeatureOn('tasks', () => restoreTaskProject(request))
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
