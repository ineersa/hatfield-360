import { create } from 'zustand'
import { isTerminalLive } from '@/components/terminal/terminal-tab-controllers'
import { onTerminalExit } from '@/lib/terminal-exits'
import { notify } from './notification-store'
import { useShellLayoutStore } from './shell-layout-store'
import { useTaskBoardStore } from './task-board-store'
import {
  linksAfterRead,
  linkTerminal,
  sameTask,
  taskAccess,
  type TaskRef,
  type TaskTerminalLink
} from './task-terminal-links'
import { currentTerminalGeneration } from './terminal-workspace'
import { useTerminalStore } from './terminal-store'

/** A Start agent the user asked for: its tab's first agent, once started, is tied to the task. */
type TaskLaunch = TaskRef & { token: string; generation: number }

/** Open Linked Task: the board opens the task once a read since `since` confirms it. */
type TaskReveal = { task: TaskRef; generation: number; since: number }

type TaskTerminalLinkState = {
  /** Kept in this window's memory only: never saved, sent to main or put in a command line. */
  links: TaskTerminalLink[]
  launches: TaskLaunch[]
  reveal: TaskReveal | null
}

export const useTaskTerminalLinkStore = create<TaskTerminalLinkState>(() => ({
  links: [],
  launches: [],
  reveal: null
}))

const set = useTaskTerminalLinkStore.setState
const get = useTaskTerminalLinkStore.getState

/** The board's word on the task: unknown while it isn't confirmed for the signed-in account. */
function boardRevokes(task: TaskRef): boolean {
  const board = useTaskBoardStore.getState()
  return board.verified && taskAccess(task, board.repositories) === 'revoked'
}

/**
 * Ties the live terminal to the task. One tied to another task moves only with `move`, the user's
 * explicit choice; `gone` when the terminal has ended or belongs to another workspace.
 */
export function linkTask(
  task: TaskRef,
  terminalId: string,
  move: boolean
): 'linked' | 'linked-elsewhere' | 'gone' {
  const generation = currentTerminalGeneration()
  if (generation === undefined || !isTerminalLive(terminalId) || boardRevokes(task)) return 'gone'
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

/**
 * The tab's agent started in `terminalId`, or couldn't start (undefined): the launch is used up
 * either way. It is tied only to a terminal still live in the workspace it was asked in.
 */
export function fulfilTaskLaunch(token: string, terminalId: string | undefined): void {
  const launch = get().launches.find((each) => each.token === token)
  if (launch === undefined) return
  set((state) => ({ launches: state.launches.filter((each) => each.token !== token) }))
  if (terminalId === undefined || launch.generation !== currentTerminalGeneration()) return
  linkTask(launch, terminalId, false)
}

/** Open Linked Task: shows the Tasks view, which opens the task once a fresh read confirms it. */
export function revealLinkedTask(terminalId: string): void {
  const link = linkOf(get().links, terminalId)
  const generation = currentTerminalGeneration()
  if (link === undefined || link.generation !== generation || !isTerminalLive(terminalId)) {
    unlinkTerminal(terminalId)
    notify({ severity: 'warning', title: 'The terminal is no longer linked to a task' })
    return
  }
  useShellLayoutStore.setState({ activeView: 'tasks', settingsOpen: false })
  set({ reveal: { task: link, generation, since: Date.now() } })
}

export const clearReveal = (): void => set({ reveal: null })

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

useTaskBoardStore.subscribe((board, previous) => {
  if (!board.verified || (previous.verified && board.repositories === previous.repositories)) return
  const { links, launches } = get()
  const kept = linksAfterRead(links, board.repositories)
  const waiting = linksAfterRead(launches, board.repositories)
  if (kept.length !== links.length || waiting.length !== launches.length)
    set({ links: kept, launches: waiting })
})

// An Open Linked Task left before the board could open it is dropped, not kept for later.
useShellLayoutStore.subscribe((layout) => {
  if (get().reveal !== null && (layout.activeView !== 'tasks' || layout.settingsOpen)) clearReveal()
})
