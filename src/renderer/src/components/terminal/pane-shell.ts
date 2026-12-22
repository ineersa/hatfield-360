import { notify } from '@/state/notification-store'
import type { AgentLaunch } from '../../../../shared/agent-api'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { discardSession, listenToSession } from '@/lib/terminal-output-router'
import { noteTerminalExit } from '@/lib/terminal-exits'
import type { TerminalExit, TerminalSession } from '../../../../shared/terminal-api'
import { mainErrorMessage } from '@/lib/main-error-message'
import { hatfieldRestoreTurn } from './hatfield-restore-queue'

/** A shell resizes once the size settles, not on every frame of a window or divider drag. */
const RESIZE_SETTLE_MS = 60
const UNPAINTED_START_MS = 1000

export type PaneShell = {
  /** Ends the shell (if it still runs) and stops listening. */
  dispose: () => void
}

function showExited(pane: ManagedPane, text: string, onRestart?: () => void): void {
  pane.container.dataset.exited = 'true'
  const badge = document.createElement('div')
  badge.className = 'pane-exit-badge'
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  status.textContent = text
  badge.appendChild(status)
  if (onRestart) {
    const restart = document.createElement('button')
    restart.type = 'button'
    restart.className = 'pane-restart'
    restart.textContent = 'Restart'
    restart.addEventListener('click', onRestart)
    badge.appendChild(restart)
  }
  pane.container.appendChild(badge)
  pane.terminal.options.cursorBlink = false
}

/**
 * Takes away what an ended program left on its pane, so another can start there. Its terminal ID
 * and the exited mark stay until the next program starts.
 */
export function clearExited(pane: ManagedPane): void {
  for (const badge of pane.container.querySelectorAll('.pane-exit-badge')) badge.remove()
  delete pane.container.dataset.pendingConversation
  pane.terminal.reset()
  pane.terminal.options.cursorBlink = true
}

type TerminalSize = { cols: number; rows: number }

/** How a pane's program starts and what its ending means. */
type PaneProgram = {
  /**
   * Starts it at the pane's first size; resolves with the session and the size it runs at, or null
   * when there is nothing to run and the pane's owner has dealt with that.
   */
  start: (size: TerminalSize) => Promise<{ session: TerminalSession; size: TerminalSize } | null>
  /** Named in the line a failed start writes: "The shell couldn't start: …". */
  name: string
  /** Whether a clean exit with a nonzero code ends the pane too, as a shell's does. */
  endsOnAnyExitCode: boolean
  /** It ended itself: the pane closes. */
  onEnded: () => void
  onStarted?: () => void
  /** It ended with an error, a signal, or a code that keeps the pane open. */
  onFailedExit?: (exit: TerminalExit) => void
  onStartFailed?: (error: unknown) => void
  /** Offered on the pane once it ended without closing: runs the program again there. */
  onRestart?: () => void
  /** False for one-shot launches that must be started again from their view after a start refusal. */
  restartOnStartFailure?: boolean
}

/**
 * Runs a program in the pane once its terminal has its first size, and wires keys, output and
 * resizes. One killed by a signal keeps its pane, with a badge, so its last output can be read.
 */
export function startPaneProgram(pane: ManagedPane, program: PaneProgram): PaneShell {
  const { terminal } = pane
  let sessionId: string | null = null
  let exited = false
  let disposed = false
  let stopListening: (() => void) | null = null
  let resizeTimer: ReturnType<typeof setTimeout> | null = null
  const typedBeforeStart: string[] = []

  const onData = terminal.onData((data) => {
    if (exited) return
    if (sessionId) void window.desktop.writeTerminal(sessionId, data).catch(() => undefined)
    else typedBeforeStart.push(data)
  })
  const onResize = terminal.onResize(({ cols, rows }) => {
    if (!sessionId || exited) return
    const id = sessionId
    if (resizeTimer) clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      resizeTimer = null
      void window.desktop.resizeTerminal(id, cols, rows).catch(() => undefined)
    }, RESIZE_SETTLE_MS)
  })

  let begun = false
  const begin = (): void => {
    if (begun || disposed) return
    begun = true
    program
      .start({ cols: terminal.cols, rows: terminal.rows })
      .then((started) => {
        if (!started) return
        const { session, size } = started
        if (disposed) {
          discardSession(session.id)
          void window.desktop.killTerminal(session.id)
          return
        }
        sessionId = session.id
        delete pane.container.dataset.exited
        pane.container.dataset.terminalId = session.id
        pane.container.dataset.pid = String(session.pid)
        program.onStarted?.()
        stopListening = listenToSession(session.id, {
          // Acknowledged once xterm has parsed it, so main reads the shell only as fast as it draws.
          data: (data) =>
            terminal.write(data, () => {
              void window.desktop.ackTerminalOutput(session.id, data.length).catch(() => undefined)
            }),
          exit: (exit) => {
            exited = true
            noteTerminalExit(session.id)
            if (!exit.error && !exit.signal && (program.endsOnAnyExitCode || exit.exitCode === 0))
              program.onEnded()
            else {
              showExited(
                pane,
                exit.signal
                  ? `Process ended by signal ${exit.signal}`
                  : `Process exited with code ${exit.exitCode}`,
                program.onRestart
              )
              program.onFailedExit?.(exit)
            }
          }
        })
        for (const data of typedBeforeStart.splice(0)) {
          void window.desktop.writeTerminal(session.id, data).catch(() => undefined)
        }
        // The pane may have been resized while the program was starting.
        if (terminal.cols !== size.cols || terminal.rows !== size.rows) {
          void window.desktop
            .resizeTerminal(session.id, terminal.cols, terminal.rows)
            .catch(() => undefined)
        }
      })
      .catch((error: unknown) => {
        if (disposed) return
        exited = true
        showExited(
          pane,
          `The ${program.name} couldn't start`,
          program.restartOnStartFailure === false ? undefined : program.onRestart
        )
        program.onStartFailed?.(error)
        terminal.write(
          `\x1b[31mThe ${program.name} couldn't start: ${mainErrorMessage(error)}\x1b[0m\r\n`
        )
      })
  }
  // Two frames: the pane's first fit runs on the next one, so the program starts at the real size.
  requestAnimationFrame(() => requestAnimationFrame(begin))
  // A minimized window paints no frames: a worker opened then starts anyway, and is resized when shown.
  const unpainted = setTimeout(begin, UNPAINTED_START_MS)

  return {
    dispose: () => {
      disposed = true
      clearTimeout(unpainted)
      if (resizeTimer) clearTimeout(resizeTimer)
      onData.dispose()
      onResize.dispose()
      stopListening?.()
      if (sessionId) void window.desktop.killTerminal(sessionId).catch(() => undefined)
    }
  }
}

/**
 * Starts a shell, or an agent, for the pane. A shell that ends itself (`exit`, Ctrl+D) closes it,
 * whatever its exit code: bash exits with its last command's status. An agent that exits with a
 * nonzero code keeps its pane, with a badge, so its last output can be read. A `queued` agent waits
 * its turn among restored Hatfield sessions.
 */
export function startPaneShell(
  pane: ManagedPane,
  cwd: string | null,
  onShellEnded: () => void,
  agent?: AgentLaunch,
  onStarted?: () => void,
  restoring = false,
  queued?: { first: boolean },
  onRestart?: () => void,
  onStartFailed?: () => void,
  /** Asked just before the agent starts: false drops the launch, and its pane, starting nothing. */
  stillWanted?: () => boolean
): PaneShell {
  const closed = new AbortController()
  // Waits for a queued agent's turn; the returned `done` lets the next one go once this launch settles.
  const turn = async (size: TerminalSize): Promise<{ size: TerminalSize; done: () => void }> => {
    if (!queued) return { size, done: () => undefined }
    let told = false
    const done = await hatfieldRestoreTurn(queued.first, closed.signal, () => {
      told = true
      pane.terminal.write('\x1b[2mWaiting to restore Hatfield…\x1b[0m')
    })
    if (told) pane.terminal.write('\r\x1b[2K')
    // The pane may have been resized while it waited.
    return { size: { cols: pane.terminal.cols, rows: pane.terminal.rows }, done }
  }
  const shell = startPaneProgram(pane, {
    start: async (first) => {
      if (restoring && agent && !cwd) throw new Error('The saved terminal folder is unavailable.')
      const { size, done } = await turn(first)
      try {
        if (stillWanted?.() === false) {
          onShellEnded()
          return null
        }
        return {
          session: await (agent
            ? window.desktop.launchAgent({ ...agent, ...size })
            : window.desktop.spawnTerminal({ ...(cwd ? { cwd } : {}), ...size })),
          size
        }
      } finally {
        done()
      }
    },
    name: agent ? 'agent' : 'shell',
    endsOnAnyExitCode: !agent,
    onEnded: onShellEnded,
    ...(onStarted ? { onStarted } : {}),
    ...(onRestart ? { onRestart } : {}),
    ...(agent && 'task' in agent.target ? { restartOnStartFailure: false } : {}),
    onFailedExit: (exit) => {
      if (restoring && agent)
        notify({
          severity: 'error',
          title: 'Could not restore agent',
          body: exit.error ?? `The agent exited with code ${exit.exitCode}.`
        })
    },
    onStartFailed: (error) => {
      onStartFailed?.()
      if (restoring)
        notify({
          severity: 'error',
          title: 'Could not restore terminal',
          body: mainErrorMessage(error)
        })
    }
  })
  return {
    dispose: () => {
      closed.abort()
      shell.dispose()
    }
  }
}
