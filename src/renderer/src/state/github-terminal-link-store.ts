import { create } from 'zustand'
import { isTerminalLive } from '@/components/terminal/terminal-tab-controllers'
import { onTerminalExit } from '@/lib/terminal-exits'
import { useDependabotStore } from './dependabot-store'
import { showsOrdinaryQueue, useGitHubAttentionStore } from './github-attention-store'
import {
  accountConfirmed,
  type GitHubTarget,
  type GitHubTerminalLink,
  linkable,
  linksAfterAlerts,
  linksAfterView,
  linkTerminal,
  sameTarget
} from './github-terminal-links'
import { sameScope } from '../../../shared/github-attention'
import { useShellLayoutStore } from './shell-layout-store'
import { currentTerminalGeneration } from './terminal-workspace'
import { useTerminalStore } from './terminal-store'

/** A Launch agent opening its tab: the agent's terminal, once started, is tied to the target. */
type GitHubLaunch = GitHubTarget & { ticket: string; generation: number }

type GitHubTerminalLinkState = {
  /** Kept in this window's memory only: never saved, sent to main or put in a command line. */
  links: GitHubTerminalLink[]
  launches: GitHubLaunch[]
  /** One-shot Attention link to re-expand on returning from Open linked terminal; memory-only. */
  returnExpanded: GitHubTerminalLink | null
}

export const useGitHubTerminalLinkStore = create<GitHubTerminalLinkState>(() => ({
  links: [],
  launches: [],
  returnExpanded: null
}))

const set = useGitHubTerminalLinkStore.setState
const get = useGitHubTerminalLinkStore.getState

/** The ticket a tab's own first agent launches with, when the GitHub view's Launch agent opened it. */
const ticketOf = (tab: ReturnType<typeof useTerminalStore.getState>['tabs'][number]) =>
  tab.agent !== undefined && 'github' in tab.agent.target ? tab.agent.target.github : undefined

/** GitHub turned off: every link and launch waiting for its terminal goes; the terminals keep running. */
export function forgetGitHubTerminalLinks(): void {
  set({ links: [], launches: [], returnExpanded: null })
}

/** Records a one-shot return target when jumping to a linked terminal from an expanded Attention row. */
export function rememberLinkedReturn(target: GitHubTarget, terminalId: string): void {
  const generation = currentTerminalGeneration()
  const link =
    target.subject.kind !== 'security' &&
    linkable(target.subject) &&
    generation !== undefined &&
    isTerminalLive(terminalId)
      ? (get().links.find(
          (each) =>
            each.generation === generation &&
            each.terminalId === terminalId &&
            sameTarget(each, target)
        ) ?? null)
      : null
  set({ returnExpanded: link })
}

export function clearLinkedReturn(): void {
  if (get().returnExpanded !== null) set({ returnExpanded: null })
}

/** Records a Launch agent whose tab is about to open with `ticket`, in the workspace of `generation`. */
export function beginGitHubLaunch(target: GitHubTarget, ticket: string, generation: number): void {
  const { account, subject } = target
  if (!linkable(subject)) return
  set((state) => ({ launches: [...state.launches, { account, subject, ticket, generation }] }))
}

/**
 * The launch's agent started in `terminalId`, or couldn't start (undefined): used up either way. It
 * is tied only to a terminal still live in the workspace it was launched in, and only while nothing
 * dropped the launch meanwhile (GitHub off, the account lost, the tab closed).
 */
export function fulfilGitHubLaunch(ticket: string, terminalId: string | undefined): void {
  const launch = get().launches.find((each) => each.ticket === ticket)
  if (launch === undefined) return
  set((state) => ({ launches: state.launches.filter((each) => each.ticket !== ticket) }))
  const { account, subject, generation } = launch
  if (
    terminalId === undefined ||
    generation !== currentTerminalGeneration() ||
    !isTerminalLive(terminalId)
  )
    return
  set((state) => ({
    links: linkTerminal(state.links, { account, subject, terminalId, generation })
  }))
}

/** Link terminal…: ties a live terminal to a target the view confirms for its account now. */
export function linkGitHubTerminal(
  target: GitHubTarget,
  terminalId: string
): 'linked' | 'gone' | 'unconfirmed' {
  if (
    !linkable(target.subject) ||
    !accountConfirmed(useGitHubAttentionStore.getState().view, target.account)
  )
    return 'unconfirmed'
  const generation = currentTerminalGeneration()
  if (generation === undefined || !isTerminalLive(terminalId)) return 'gone'
  const { account, subject } = target
  set((state) => ({
    links: linkTerminal(state.links, { account, subject, terminalId, generation })
  }))
  return 'linked'
}

/** Unties the terminal from the target alone; it keeps running, and its other links stay. */
export function unlinkGitHubTerminal(target: GitHubTarget, terminalId: string): void {
  set((state) => ({
    links: state.links.filter(
      (link) => !(link.terminalId === terminalId && sameTarget(link, target))
    )
  }))
}

// Any link removal (unlink, exit, close, workspace switch, account/alert drop) cancels its return.
useGitHubTerminalLinkStore.subscribe((state, previous) => {
  if (
    state.returnExpanded !== null &&
    state.links !== previous.links &&
    !state.links.includes(state.returnExpanded)
  )
    set({ returnExpanded: null })
})

// A link lasts as long as its terminal's program: its exit, even in a pane kept open to read,
// a Restart (a new terminal), the pane's or tab's closing and a workspace switch all end it.
onTerminalExit((terminalId) =>
  set((state) => ({ links: state.links.filter((link) => link.terminalId !== terminalId) }))
)

useTerminalStore.subscribe((terminals, previous) => {
  if (terminals.tabTerminals === previous.tabTerminals && terminals.tabs === previous.tabs) return
  const live = new Set(Object.values(terminals.tabTerminals).flat())
  const tickets = new Set(terminals.tabs.flatMap((tab) => ticketOf(tab) ?? []))
  const generation = currentTerminalGeneration()
  const { links, launches } = get()
  const kept = links.filter((link) => link.generation === generation && live.has(link.terminalId))
  const waiting = launches.filter(
    (launch) => launch.generation === generation && tickets.has(launch.ticket)
  )
  if (kept.length !== links.length || waiting.length !== launches.length)
    set({ links: kept, launches: waiting })
})

// Unrelated navigation (another view or Settings) cancels the one-shot linked-row return.
useShellLayoutStore.subscribe((layout, previous) => {
  if (get().returnExpanded === null) return
  if (
    layout.settingsOpen ||
    (layout.activeView !== previous.activeView &&
      layout.activeView !== 'agents' &&
      layout.activeView !== 'github')
  )
    set({ returnExpanded: null })
})

/** Keeps what `after` keeps of the links and of the launches waiting for their terminals. */
function keep(after: <T extends GitHubTarget>(links: readonly T[]) => T[]): void {
  const { links, launches } = get()
  const kept = after(links)
  const waiting = after(launches)
  if (kept.length !== links.length || waiting.length !== launches.length)
    set({ links: kept, launches: waiting })
}

// Each view of the accounts gh confirms drops what is no longer theirs; closing the view doesn't.
useGitHubAttentionStore.subscribe((attention, previous) => {
  if (attention.view !== previous.view) keep((links) => linksAfterView(links, attention.view))
  if (
    get().returnExpanded !== null &&
    (!showsOrdinaryQueue(attention) ||
      (attention.view !== null &&
        (attention.filter !== previous.filter ||
          attention.query !== previous.query ||
          !sameScope(attention.scope, previous.scope))))
  )
    set({ returnExpanded: null })
})

// A read of the alerts that GitHub refused for a repository drops its alerts' links.
useDependabotStore.subscribe((alerts, previous) => {
  const { view } = alerts
  if (view === previous.view || view?.status !== 'ready') return
  keep((links) => linksAfterAlerts(links, view.sources))
})
