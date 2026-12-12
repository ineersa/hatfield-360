import type { WebContents } from 'electron'
import { isPlainObject } from '../../shared/plain-object'
import { BRANCH_CHANNELS } from '../../shared/branch-api'
import {
  type GitOutcome,
  type HunkKind,
  SOURCE_CONTROL_CHANNELS
} from '../../shared/source-control-api'
import {
  createBranch,
  deleteBranch,
  listBranches,
  previewSwitch,
  switchBranch
} from '../git/branches'
import { sourceControlStatus, workingTreeOf, workspaceTreeOf } from '../git/source-control-groups'
import {
  abortOperation,
  addUntrackedFiles,
  commitChanges,
  fetchRemote,
  ignoreUntrackedFile,
  lastCommitMessage,
  leftoverIndexLock,
  listUntrackedFolder,
  pullBranch,
  pushBranch,
  repositoryPaths,
  rollbackChanges
} from '../git/source-control'
import { changeDiff } from '../git/change-diff'
import { dropStash, listStashes, listStashFiles, stashChanges, unstash } from '../git/stash'
import { STASH_CHANNELS } from '../../shared/stash-api'
import { REVIEW_CHANNELS } from '../../shared/review-api'
import { listPullRequests, repositoryReview } from '../git/review'
import { worktreeStore } from '../git/worktree-store'
import {
  answerHunkQuestionsIn,
  hunkNotesIn,
  hunkSessionIn,
  openHunkSelection,
  launchHunk,
  showFileInHunk,
  loadPullRequestComments,
  publishPullRequestNotes
} from '../terminal/hunk-terminal'
import { gridSize } from '../terminal/terminal-request'
import { existingDirectory } from './terminal-ipc'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { addHunkNote, hunkNotesInFile, showInHunk } from '../terminal/hunk-editor'
import { handleTrusted } from './trusted-ipc'
import { worktreesListed } from './worktree-ipc'

/** The workspace working tree a request names, once the worktrees have been listed. */
const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => false
  )

export async function workingTree(root: unknown) {
  await worktreesListed()
  return workingTreeOf(worktreeStore.view(), root)
}

const HUNK_KINDS = new Set<unknown>([
  'review',
  'log',
  'stash',
  'branch',
  'pull-request'
] satisfies HunkKind[])
const isHunkKind = (value: unknown): value is HunkKind => HUNK_KINDS.has(value)

/** The git action each window is running, by its webContents id: only that window may stop it. */
const runningActions = new Map<number, AbortController>()

/** Runs `action` so the window that asked can cancel it; a cancelled one reports a leftover lock. */
async function cancellable<T extends GitOutcome>(
  sender: WebContents,
  root: string,
  action: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  runningActions.get(sender.id)?.abort()
  runningActions.set(sender.id, controller)
  try {
    const result = await action(controller.signal)
    if (result.ok || !result.cancelled) return result
    const lock = await leftoverIndexLock(root)
    return lock === null
      ? result
      : {
          ...result,
          output: `${result.output}${result.output === '' || result.output.endsWith('\n') ? '' : '\n'}${lock} is still there. If no other git command is running in this repository, delete it.\n`
        }
  } finally {
    if (runningActions.get(sender.id) === controller) runningActions.delete(sender.id)
  }
}

/** Runs a branch action, then lists the repository's worktrees again: their branches changed. */
async function onBranches<T extends GitOutcome>(
  sender: WebContents,
  request: unknown,
  action: (root: string, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const { root, repository } = await workingTree(request)
  try {
    return await cancellable(sender, root, (signal) => action(root, signal))
  } finally {
    await worktreeStore.relist(repository)
  }
}

const filePath = (value: unknown): string => {
  if (typeof value !== 'string' || !isAbsolute(value) || value.length > 4096)
    throw new Error('Invalid path.')
  return value
}

const lineNumber = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error('Invalid line.')
  return value
}

const terminalIdList = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > 64) throw new Error('Invalid terminals.')
  const ids: unknown[] = value
  return ids.map((id) => {
    if (typeof id !== 'string') throw new Error('Invalid terminal.')
    return id
  })
}

export function registerSourceControlIpc(): void {
  handleTrusted(SOURCE_CONTROL_CHANNELS.status, async () => {
    await worktreesListed()
    return sourceControlStatus(worktreeStore.view())
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.commit, async (event, request) => {
    if (!isPlainObject(request) || typeof request.amend !== 'boolean')
      throw new Error('Invalid commit request.')
    const { root } = await workingTree(request.root)
    const { paths, message, amend } = request
    return cancellable(event.sender, root, (signal) =>
      commitChanges(root, { paths, message, amend }, signal)
    )
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.lastCommitMessage, async (_event, root) =>
    lastCommitMessage((await workingTree(root)).root)
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.push, async (event, request) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => pushBranch(root, signal))
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.pull, async (event, request) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => pullBranch(root, signal))
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.rollback, async (event, request, paths) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => rollbackChanges(root, paths, signal))
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.fetch, async (event, request) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => fetchRemote(root, signal))
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.addUntracked, async (event, request, paths) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => addUntrackedFiles(root, paths, signal))
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.listUntrackedFolder, async (_event, root, path) =>
    listUntrackedFolder((await workingTree(root)).root, path)
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.ignoreUntracked, async (_event, root, path) =>
    ignoreUntrackedFile((await workingTree(root)).root, path)
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.abortOperation, async (event, request, operation) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => abortOperation(root, operation, signal))
  })

  // The panel asks on its own for every row it shows, so a row that just left the workspace isn't an error.
  handleTrusted(REVIEW_CHANNELS.repository, async (_event, root) => {
    await worktreesListed()
    const tree = workspaceTreeOf(worktreeStore.view(), root)
    // Deleted before main's worktree list caught up: as good as gone.
    if (tree === null || !(await isDirectory(tree.root))) return null
    return repositoryReview(tree.root)
  })

  handleTrusted(REVIEW_CHANNELS.pullRequests, async (_event, root) =>
    listPullRequests((await workingTree(root)).root)
  )

  handleTrusted(STASH_CHANNELS.list, async (_event, root) =>
    listStashes((await workingTree(root)).root)
  )

  handleTrusted(STASH_CHANNELS.files, async (_event, root, id) =>
    listStashFiles((await workingTree(root)).root, id)
  )

  handleTrusted(STASH_CHANNELS.push, async (event, request) => {
    if (!isPlainObject(request)) throw new Error('Invalid stash request.')
    const { root } = await workingTree(request.root)
    const { paths, untracked, message } = request
    return cancellable(event.sender, root, (signal) =>
      stashChanges(root, { paths, untracked, message }, signal)
    )
  })

  handleTrusted(STASH_CHANNELS.apply, async (event, request, id, pop) => {
    if (typeof pop !== 'boolean') throw new Error('Invalid unstash request.')
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => unstash(root, id, pop, signal))
  })

  handleTrusted(STASH_CHANNELS.drop, async (event, request, id) => {
    const { root } = await workingTree(request)
    return cancellable(event.sender, root, (signal) => dropStash(root, id, signal))
  })

  handleTrusted(BRANCH_CHANNELS.list, async (_event, root) =>
    listBranches((await workingTree(root)).root)
  )

  handleTrusted(BRANCH_CHANNELS.preview, async (_event, root, branch) =>
    previewSwitch((await workingTree(root)).root, branch)
  )

  handleTrusted(BRANCH_CHANNELS.switch, (event, root, branch) =>
    onBranches(event.sender, root, (place, signal) => switchBranch(place, branch, signal))
  )

  handleTrusted(BRANCH_CHANNELS.create, (event, request) => {
    if (!isPlainObject(request)) throw new Error('Invalid branch request.')
    const { name, start, switchTo } = request
    return onBranches(event.sender, request.root, (place, signal) =>
      createBranch(place, { name, start, switchTo }, signal)
    )
  })

  handleTrusted(BRANCH_CHANNELS.delete, (event, root, name, force) =>
    onBranches(event.sender, root, (place, signal) => deleteBranch(place, name, force, signal))
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.cancel, (event) => {
    runningActions.get(event.sender.id)?.abort()
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.launchHunk, async (event, request) => {
    if (!isPlainObject(request) || !isHunkKind(request.kind))
      throw new Error('Invalid hunk request.')
    const { kind } = request
    const size = gridSize(request.cols, request.rows)
    if (!size) throw new Error('Invalid hunk terminal size.')
    const place = await workingTree(request.root)
    await existingDirectory(place.root)
    const [file = null] =
      kind === 'review' && request.file !== undefined
        ? repositoryPaths(place.root, [request.file])
        : []
    return launchHunk(event.sender, place, { kind, target: request.target, file }, size)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.hunkNoteCount, (event, terminalId) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return hunkNotesIn(event.sender, terminalId)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.loadPullRequestComments, (event, terminalId) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return loadPullRequestComments(event.sender, terminalId)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.publishPullRequestNotes, (event, terminalId) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return publishPullRequestNotes(event.sender, terminalId)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.hunkSession, (event, terminalId) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return hunkSessionIn(event.sender, terminalId)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.openHunkSelection, (event, terminalId) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return openHunkSelection(event.sender, terminalId)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.showFileInHunk, (event, terminalId, path) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return showFileInHunk(event.sender, terminalId, path)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.changeDiff, async (_event, root, path) =>
    changeDiff((await workingTree(root)).root, path)
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.answerHunkQuestions, (event, terminalId) => {
    if (typeof terminalId !== 'string') throw new Error('Invalid terminal.')
    return answerHunkQuestionsIn(event.sender, terminalId)
  })

  handleTrusted(SOURCE_CONTROL_CHANNELS.showInHunk, (event, path, line, terminalIds) =>
    showInHunk(event.sender, filePath(path), lineNumber(line), terminalIdList(terminalIds))
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.hunkNotesInFile, (event, path, terminalIds) =>
    hunkNotesInFile(event.sender, filePath(path), terminalIdList(terminalIds))
  )

  handleTrusted(SOURCE_CONTROL_CHANNELS.addHunkNote, (event, path, lines, text, terminalIds) => {
    if (!isPlainObject(lines)) throw new Error('Invalid lines.')
    const from = lineNumber(lines['from'])
    const to = lineNumber(lines['to'])
    if (from > to) throw new Error('Invalid lines.')
    if (typeof text !== 'string' || text.trim() === '' || text.length > 20_000)
      throw new Error('Invalid note.')
    return addHunkNote(
      event.sender,
      filePath(path),
      { from, to },
      text.trim(),
      terminalIdList(terminalIds)
    )
  })
}
