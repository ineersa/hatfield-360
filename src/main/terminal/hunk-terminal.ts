import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { WebContents } from 'electron'
import hunkExtension from '../../../resources/hunk/open-in-hatfield.ts?asset&asarUnpack'
import {
  SOURCE_CONTROL_CHANNELS,
  type HunkAnswers,
  type HunkKind,
  type HunkLaunch,
  type HunkSessionView,
  type HunkShow,
  type PullRequestComments,
  type PullRequestPublish
} from '../../shared/source-control-api'
import { diffBase, repositoryPaths } from '../git/source-control'
import {
  gitHubTokenEnv,
  pullRequestRepository,
  validPullRequest,
  validReviewBase
} from '../git/review'
import { stashToShow } from '../git/stash'
import { UnsupportedAgentShell } from './agent-shell-command'
import { answerHunkQuestions, hunkSessionView } from './hunk-ask'
import { newLineForOld } from './hunk-line'
import { selectedHunk } from './hunk-questions'
import { hunkNoteCount, hunkSessionIn as sessionOf, runHunk, runHunkReporting } from './hunk-notes'
import { HunkOpenServer, type HunkOpenRequest } from './hunk-open-server'
import { PullRequestNotes } from './hunk-pull-request'
import { findOnShellPath } from './shell-lookup'
import { terminalSessions } from './terminal-sessions'

const HUNK_ARGS: Record<HunkKind, (root: string, target: unknown) => Promise<string[]>> = {
  // Compared with HEAD, not the index, so staged changes show too, as the Commit panel lists them.
  // Untracked files stay out: the Commit panel lists them apart, under Unversioned Files.
  review: async (root) => ['diff', '--watch', '--exclude-untracked', await diffBase(root)],
  log: () => Promise.resolve(['log']),
  stash: async (root, target) => ['stash', 'show', await stashToShow(root, target)],
  // From where the branch left the base: the base's own later commits don't show.
  branch: async (root, target) => ['diff', `${await validReviewBase(root, target)}...HEAD`],
  // Named with origin's repository, so a fork's `upstream` remote doesn't decide which #n it is.
  'pull-request': async (root, target) => [
    'gh',
    'pr',
    validPullRequest(target),
    '--repo',
    await pullRequestRepository(root)
  ]
}

/**
 * Each hunk terminal's program and process, by terminal id, with the window that owns it, a
 * pull request tab's GitHub discussion, and the agent answering its questions, if one is.
 */
const running = new Map<
  string,
  {
    owner: WebContents
    hunk: string
    pid: number
    root: string
    pullRequest: PullRequestNotes | null
    answering: AbortController | null
  }
>()

/** `o` in a hunk tab: shows the file at the line under hunk's marker in the tab's window. */
async function openFromHunk(terminalId: string, request: HunkOpenRequest): Promise<string | null> {
  const terminal = running.get(terminalId)
  if (!terminal || terminal.owner.isDestroyed()) return 'This hunk tab has closed.'
  if (isAbsolute(request.path)) return 'The request isn’t valid.'
  const path = join(terminal.root, request.path)
  try {
    const root = await realpath(terminal.root)
    const inside = relative(root, await realpath(path))
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      return `${request.path} is outside the repository.`
    if (!(await stat(path)).isFile()) return `${request.path} isn’t a file.`
  } catch {
    return `${request.path} isn’t in the working tree.`
  }
  const line =
    request.side === 'old'
      ? request.hunk !== null && request.line !== null
        ? newLineForOld(request.hunk, request.line)
        : null
      : request.line
  terminal.owner.send(SOURCE_CONTROL_CHANNELS.openFromHunk, { path, line: line ?? 1 })
  return null
}

export const hunkOpenServer = new HunkOpenServer(openFromHunk)

/** The hunk pane's Open in Editor: hunk's selected file, at its selected hunk. */
export async function openHunkSelection(
  owner: WebContents,
  terminalId: string
): Promise<string | null> {
  const terminal = running.get(terminalId)
  if (terminal?.owner !== owner) return 'This hunk tab has closed.'
  const session = await sessionOf(terminal.hunk, terminal.pid)
  if (session === null) return 'hunk isn’t running yet.'
  const got = await runHunk(terminal.hunk, ['session', 'get', session, '--json'])
  const selected = got === null ? null : selectedHunk(got)
  if (selected === null) return 'No file is selected in hunk.'
  return openFromHunk(terminalId, {
    path: selected.filePath,
    line: selected.lines?.[0] ?? null,
    side: 'new',
    hunk: null
  })
}

/**
 * A changed file of the window's hunk tab's repository (relative, as git and hunk name it, so a
 * deleted one needs nothing on disk), shown in its hunk at its first hunk.
 */
export async function showFileInHunk(
  owner: WebContents,
  terminalId: string,
  requested: unknown
): Promise<HunkShow> {
  const terminal = running.get(terminalId)
  if (terminal?.owner !== owner) return { status: 'none', reason: 'This hunk tab has closed.' }
  const [file] = repositoryPaths(terminal.root, [requested])
  if (file === undefined) throw new Error('Invalid file path.')
  const session = await sessionOf(terminal.hunk, terminal.pid)
  if (session === null) return { status: 'none', reason: 'hunk isn’t running yet.' }
  const shown = await runHunkReporting(terminal.hunk, [
    'session',
    'navigate',
    session,
    '--file',
    file,
    '--hunk',
    '1'
  ])
  return shown.ok ? { status: 'shown', terminalId } : { status: 'none', reason: shown.error }
}

/** The window's hunk tabs among `terminalIds`, in that order. */
export const hunkTabsOf = (
  owner: WebContents,
  terminalIds: readonly string[]
): { terminalId: string; hunk: string; pid: number; root: string }[] =>
  terminalIds.flatMap((terminalId) => {
    const terminal = running.get(terminalId)
    return terminal?.owner === owner ? [{ terminalId, ...terminal }] : []
  })

/**
 * How many review notes closing the window's hunk terminal would lose: on a pull request tab the
 * user's own, as GitHub keeps the rest. 0 for any other terminal.
 */
export function hunkNotesIn(owner: WebContents, terminalId: string): Promise<number> {
  const terminal = running.get(terminalId)
  if (terminal?.owner !== owner) return Promise.resolve(0)
  return terminal.pullRequest
    ? terminal.pullRequest.unpublished()
    : hunkNoteCount(terminal.hunk, terminal.pid)
}

/** The hunk session in the window's terminal; none for any other terminal. */
export function hunkSessionIn(owner: WebContents, terminalId: string): Promise<HunkSessionView> {
  const terminal = running.get(terminalId)
  return terminal?.owner === owner
    ? hunkSessionView(terminal.hunk, terminal.pid)
    : Promise.resolve({ session: null })
}

/** Ask Agent for the window's hunk terminal: one at a time, stopped when hunk ends. */
export async function answerHunkQuestionsIn(
  owner: WebContents,
  terminalId: string
): Promise<HunkAnswers> {
  const terminal = running.get(terminalId)
  if (terminal?.owner !== owner) return { status: 'none', reason: 'hunk isn’t running' }
  if (terminal.answering !== null)
    return { status: 'none', reason: 'The agent is already answering' }
  const answering = new AbortController()
  terminal.answering = answering
  try {
    return await answerHunkQuestions(terminal.hunk, terminal.pid, terminal.root, answering.signal)
  } finally {
    terminal.answering = null
  }
}

const pullRequestIn = (owner: WebContents, terminalId: string): PullRequestNotes => {
  const terminal = running.get(terminalId)
  if (terminal?.owner !== owner || terminal.pullRequest === null)
    throw new Error('That tab is not a pull request’s, or its hunk has ended.')
  return terminal.pullRequest
}

export const loadPullRequestComments = (
  owner: WebContents,
  terminalId: string
): Promise<PullRequestComments> => pullRequestIn(owner, terminalId).load()

export const publishPullRequestNotes = (
  owner: WebContents,
  terminalId: string
): Promise<PullRequestPublish> => pullRequestIn(owner, terminalId).publish()

/**
 * Runs hunk in a terminal in `root`, found afresh on the user's shell PATH each time so installing
 * it and trying again works.
 */
export async function launchHunk(
  owner: WebContents,
  place: { root: string; project: string },
  view: { kind: HunkKind; target: unknown; file: string | null },
  size: { cols: number; rows: number }
): Promise<HunkLaunch> {
  const hunk = await findOnShellPath('hunk', place.root)
  if (hunk === null) return { status: 'missing' }
  const id = randomUUID()
  // `o` in hunk opens the line in the editor, through this extension and the app's socket.
  const open = await hunkOpenServer.register(id)
  try {
    const terminal = await terminalSessions.spawn(
      owner,
      { cwd: place.root, ...size },
      {
        id,
        project: place.project,
        executable: hunk,
        args: [
          // Before the subcommand: `hunk gh pr` takes no extension flags of its own.
          ...(open.HATFIELD_HUNK_OPEN === undefined ? [] : ['--extension', hunkExtension]),
          ...(await HUNK_ARGS[view.kind](place.root, view.target))
        ],
        env: {
          ...open,
          // The extension shows it once hunk has read the changes.
          ...(view.file === null ? {} : { HATFIELD_HUNK_FILE: view.file }),
          // hunk reads a token only from its environment; a private repository needs one.
          ...(view.kind === 'pull-request' ? await gitHubTokenEnv(place.root) : {})
        },
        onExit: () => {
          hunkOpenServer.revoke(id)
          running.get(id)?.pullRequest?.stop()
          running.get(id)?.answering?.abort()
          running.delete(id)
          return undefined
        }
      }
    )
    const pullRequest =
      view.kind === 'pull-request'
        ? new PullRequestNotes(hunk, terminal.pid, place.root, validPullRequest(view.target))
        : null
    running.set(id, {
      owner,
      hunk,
      pid: terminal.pid,
      root: place.root,
      pullRequest,
      answering: null
    })
    return { status: 'started', terminal }
  } catch (error) {
    hunkOpenServer.revoke(id)
    if (error instanceof UnsupportedAgentShell)
      throw new Error('hunk terminals require Bash, Zsh or Fish as your default shell.', {
        cause: error
      })
    throw error
  }
}
