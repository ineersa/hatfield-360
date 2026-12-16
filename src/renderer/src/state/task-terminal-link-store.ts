import { create } from 'zustand'
import { isTerminalLive } from '@/components/terminal/terminal-tab-controllers'
import { onTerminalExit } from '@/lib/terminal-exits'
import { notify } from './notification-store'
import { useSettingsStore } from './settings-store'
import { useShellLayoutStore, viewAvailable } from './shell-layout-store'
import { useTaskBoardStore } from './task-board-store'
import { useTaskHistoryStore } from './task-history-store'
import {
  linksAfterRead,
  linkTerminal,
  readFailed,
  revealHolds,
  sameTask,
  taskAccess,
  type TaskRef,
  type TaskReveal,
  type TaskTerminalLink
} from './task-terminal-links'
import { currentTerminalGeneration } from './terminal-workspace'
import { useTerminalStore } from './terminal-store'

/** A Start agent the user asked for: its tab's first agent, once started, is tied to the task. */
type TaskLaunch = TaskRef & { token: string; generation: number }

type TaskTerminalLinkState = {
  /** Kept in this window's memory only: never saved, sent to main or put in a command line. */
  links: TaskTerminalLink[]
  launches: TaskLaunch[]
  reveal: TaskReveal | null
  /** How many board reads have confirmed the signed-in account so far: a reveal waits for the next. */
  confirmedReads: number
}

export const useTaskTerminalLinkStore = create<TaskTerminalLinkState>(() => ({
  links: [],
  launches: [],
  reveal: null,
  confirmedReads: 0
}))

const set = useTaskTerminalLinkStore.setState
const get = useTaskTerminalLinkStore.getState

/** Counts the times Tasks was turned off: a Start agent asked for before never opens a tab after. */
let epoch = 0

/** Marks a Start agent's start: hand it back to {@link launchStillWanted} before the tab opens. */
export const taskLaunchEpoch = (): number => epoch

/** Whether a Start agent begun at `asked` may still open its tab: Tasks is on and wasn't turned off since. */
export function launchStillWanted(asked: number): boolean {
  const { loaded, values } = useSettingsStore.getState()
  return asked === epoch && viewAvailable('tasks', loaded, values)
}

/**
 * Tasks turned off: every link, Start agent waiting for its terminal and Open Linked Task goes.
 * The terminals keep running, untied.
 */
export function forgetTaskLinks(): void {
  epoch++
  set({ links: [], launches: [], reveal: null })
}

/** What the board, if it is confirmed for the signed-in account now, says of the task. */
function boardAccess(task: TaskRef): ReturnType<typeof taskAccess> | 'unread' {
  const board = useTaskBoardStore.getState()
  return board.verified ? taskAccess(task, board.repositories) : 'unread'
}

function bind(
  task: TaskRef,
  terminalId: string,
  move: boolean
): 'linked' | 'linked-elsewhere' | 'gone' {
  const generation = currentTerminalGeneration()
  if (generation === undefined || !isTerminalLive(terminalId)) return 'gone'
  const { repository, viewer, number } = task
  const links = linkTerminal(
    get().links,
    { repository, viewer, number, terminalId, generation },
    move
  )
  if (links === 'linked-elsewhere') return links
  set({ links })
  return 'linked'
}

/**
 * Link terminal: ties the live terminal to a task the board confirms now, not from a stale or
 * failed read. One tied to another task moves only with `move`, the user's explicit choice.
 */
export function linkTask(
  task: TaskRef,
  terminalId: string,
  move: boolean
): 'linked' | 'linked-elsewhere' | 'gone' | 'unconfirmed' {
  if (boardAccess(task) !== 'confirmed') return 'unconfirmed'
  return bind(task, terminalId, move)
}

export function unlinkTerminal(terminalId: string): void {
  set((state) => ({ links: state.links.filter((link) => link.terminalId !== terminalId) }))
}

const unlinkTask = (task: TaskRef): void =>
  set((state) => ({ links: state.links.filter((link) => !sameTask(link, task)) }))

/** The task the terminal is tied to, if any. */
export const linkOf = (
  links: readonly TaskTerminalLink[],
  terminalId: string | null
): TaskTerminalLink | undefined =>
  terminalId === null ? undefined : links.find((link) => link.terminalId === terminalId)

/** Records a Start agent for the tab about to open; returns the token the tab carries. */
export function beginTaskLaunch(task: TaskRef, generation: number): string {
  const token = crypto.randomUUID()
  const { repository, viewer, number } = task
  set((state) => ({
    launches: [...state.launches, { repository, viewer, number, token, generation }]
  }))
  return token
}

/** Whether the tab's Start agent is still wanted now: Tasks is on and hasn't dropped it. */
export const taskLaunchPending = (token: string): boolean =>
  launchStillWanted(epoch) &&
  get().launches.some(
    (launch) => launch.token === token && launch.generation === currentTerminalGeneration()
  )

/**
 * The tab's agent started in `terminalId`, or couldn't start (undefined): the launch is used up
 * either way. It is tied only to a terminal still live in the workspace it was asked in.
 */
export function fulfilTaskLaunch(token: string, terminalId: string | undefined): void {
  const launch = get().launches.find((each) => each.token === token)
  if (launch === undefined) return
  set((state) => ({ launches: state.launches.filter((each) => each.token !== token) }))
  if (terminalId === undefined || launch.generation !== currentTerminalGeneration()) return
  // Started from a confirmed task; the board, likely closed meanwhile, may since have revoked it.
  if (boardAccess(launch) === 'revoked') return
  bind(launch, terminalId, false)
}

/** Open Linked Task: shows the Tasks view, which opens the task once a fresh read confirms it. */
export function revealLinkedTask(terminalId: string): void {
  // With Tasks off there is no task to show; its links are gone with it.
  if (!launchStillWanted(epoch)) return
  const link = linkOf(get().links, terminalId)
  const generation = currentTerminalGeneration()
  if (link === undefined || link.generation !== generation || !isTerminalLive(terminalId)) {
    unlinkTerminal(terminalId)
    notify({ severity: 'warning', title: 'The terminal is no longer linked to a task' })
    return
  }
  const layout = useShellLayoutStore.getState()
  const shown = layout.activeView === 'tasks' && !layout.settingsOpen
  const { repository, viewer, number } = link
  set({
    reveal: {
      task: { repository, viewer, number },
      terminalId,
      generation,
      afterRead: get().confirmedReads,
      doneAsked: false
    }
  })
  useTaskHistoryStore.getState().setView('board')
  useShellLayoutStore.setState({ activeView: 'tasks', settingsOpen: false })
  // A board already open is read again; one opening now is read as it opens.
  if (shown) useTaskBoardStore.getState().refresh()
}

export const clearReveal = (): void => set({ reveal: null })

/** The reveal waits for the next confirmed read, having shown Done for it if `doneAsked`. */
export function awaitNextRead(reveal: TaskReveal, doneAsked: boolean): void {
  if (get().reveal !== reveal) return
  set({ reveal: { ...reveal, afterRead: get().confirmedReads, doneAsked } })
}

/** The task left the board, or is now another account's: its links go. */
export function dropTaskLinks(task: TaskRef): void {
  unlinkTask(task)
  set((state) => ({ launches: state.launches.filter((each) => !sameTask(each, task)) }))
}

// A link lasts as long as its terminal's program: its exit, even in a pane kept open to read,
// a Restart (a new terminal), the pane's or tab's closing and a workspace switch all end it.
onTerminalExit(unlinkTerminal)

useTerminalStore.subscribe((terminals, previous) => {
  if (terminals.tabTerminals === previous.tabTerminals && terminals.tabs === previous.tabs) return
  const live = new Set(Object.values(terminals.tabTerminals).flat())
  const tokens = new Set(terminals.tabs.flatMap((tab) => tab.taskLaunch ?? []))
  const generation = currentTerminalGeneration()
  const { links, launches } = get()
  const kept = links.filter((link) => link.generation === generation && live.has(link.terminalId))
  const waiting = launches.filter(
    (launch) => launch.generation === generation && tokens.has(launch.token)
  )
  if (kept.length !== links.length || waiting.length !== launches.length)
    set({ links: kept, launches: waiting })
})

// Each read that confirms the account counts, and drops what it revoked. One that ends without
// confirming it ends a pending Open Linked Task: it isn't left to open on some later read.
useTaskBoardStore.subscribe((board, previous) => {
  if (readFailed(previous, board) && get().reveal !== null) {
    clearReveal()
    notify({ severity: 'warning', title: 'The tasks couldn’t be read to open the linked task' })
  }
  // Done hidden again while the reveal waited to look among completed tasks: it is given up.
  if (board.hideDone && !previous.hideDone && get().reveal?.doneAsked === true) clearReveal()
  if (!board.verified || (previous.verified && board.repositories === previous.repositories)) return
  const { links, launches, confirmedReads } = get()
  set({
    links: linksAfterRead(links, board.repositories),
    launches: linksAfterRead(launches, board.repositories),
    confirmedReads: confirmedReads + 1
  })
})

// A reveal goes with its link: an exit, close, Restart, unlink, move, revocation or workspace
// switch ends the link, and so the jump it asked for.
useTaskTerminalLinkStore.subscribe((state) => {
  if (state.reveal !== null && !revealHolds(state.reveal, state.links)) set({ reveal: null })
})

// An Open Linked Task left before the board could open it is dropped, not kept for later.
useShellLayoutStore.subscribe((layout) => {
  if (get().reveal !== null && (layout.activeView !== 'tasks' || layout.settingsOpen)) clearReveal()
})

// History opened instead of the board: the jump asked for is dropped.
useTaskHistoryStore.subscribe((history) => {
  if (get().reveal !== null && history.view !== 'board') clearReveal()
})
