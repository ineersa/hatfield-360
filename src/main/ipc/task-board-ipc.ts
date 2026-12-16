import { projectRepositories } from '../../shared/project-repositories'
import {
  TASK_BOARD_CHANNELS,
  type TaskBoard,
  type TaskBoardRequest
} from '../../shared/task-board-api'
import { worktreeStore } from '../git/worktree-store'
import { trackedTaskSources } from '../github/attention-store'
import {
  pinnedChecked,
  readTaskBoard,
  readTaskDetails,
  rememberConfirmed
} from '../tasks/task-board'
import { isPlainObject } from '../../shared/plain-object'
import { handleTrusted } from './trusted-ipc'
import { worktreesListed } from './worktree-ipc'

/** The folders whose settings name task repositories: the open workspace's, never the renderer's. */
async function taskFolders(): Promise<string[]> {
  await worktreesListed()
  return worktreeStore.view().flatMap((project) => {
    const repositories = projectRepositories(project).map((repository) => repository.folder)
    return repositories.length > 0 ? repositories : [project.folder]
  })
}

/** Board reads under way, by what they read: the same read asked again shares the answer. */
const boardReads = new Map<string, Promise<TaskBoard>>()

/** Board reads begun, and the latest whose confirmations task details follow. */
let boardsBegun = 0
let boardConfirmed = 0

export function registerTaskBoardIpc(): void {
  handleTrusted(TASK_BOARD_CHANNELS.read, (_event, request) => {
    if (
      !isPlainObject(request) ||
      typeof request['done'] !== 'boolean' ||
      (request['reread'] !== 'none' &&
        request['reread'] !== 'expired' &&
        request['reread'] !== 'all')
    )
      throw new Error('Invalid task board request.')
    const asked: TaskBoardRequest = {
      done: request['done'],
      reread: request['reread']
    }
    return (async (): Promise<TaskBoard> => {
      const folders = await taskFolders()
      const pins = await trackedTaskSources()
      // Shared only by reads of the same workspace and pins: one begun for others answers for them.
      const key = JSON.stringify([asked, folders, pins])
      const running = boardReads.get(key)
      if (running !== undefined) return running
      const read = (async (): Promise<TaskBoard> => {
        const begun = ++boardsBegun
        const { board, confirmations } = await readTaskBoard(folders, pins, asked)
        // Accounts may have changed while it read: a pinned repository shows only for its own.
        const checked = pins.length === 0 ? board : pinnedChecked(board, await trackedTaskSources())
        // A read begun earlier than one already applied would set older confirmations.
        if (begun > boardConfirmed) {
          boardConfirmed = begun
          rememberConfirmed(checked, confirmations)
        }
        return checked
      })().finally(() => boardReads.delete(key))
      boardReads.set(key, read)
      return read
    })()
  })
  handleTrusted(TASK_BOARD_CHANNELS.details, async (_event, request) => {
    try {
      return await readTaskDetails(request, await taskFolders(), await trackedTaskSources())
    } catch {
      // What failed could quote anything it read: the answer is in the app's words.
      return { status: 'failed', message: 'The issue couldn’t be read.' }
    }
  })
}
