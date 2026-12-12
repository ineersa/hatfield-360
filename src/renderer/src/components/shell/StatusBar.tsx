import { useEffect } from 'react'
import { Activity, MessageCircle } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { jumpToNextWaitingAgent } from '@/components/workspace/jump-to-waiting-agent'
import { cn } from '@/lib/class-names'
import { appShortcutLabel } from '@/lib/keymap-match'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { useAppInfoStore } from '@/state/app-info-store'
import { type EditorCaret, useEditorCaretStore } from '@/state/editor-selection'
import { useKeymapStore } from '@/state/keymap-store'
import { useTerminalStore } from '@/state/terminal-store'
import { agentSummary } from '@/state/waiting-agents'
import { LanguageServerStatus } from './LanguageServerStatus'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'

/** `2:22`, or `2:22 (10 chars, 1 line break)` with a selection, as JetBrains shows it. */
function caretLabel({ line, column, chars, lineBreaks }: EditorCaret): string {
  if (chars === 0) return `${line}:${column}`
  const parts = [`${chars} ${chars === 1 ? 'char' : 'chars'}`]
  if (lineBreaks > 0) parts.push(`${lineBreaks} ${lineBreaks === 1 ? 'line break' : 'line breaks'}`)
  return `${line}:${column} (${parts.join(', ')})`
}

/** The shown editor's caret, line separator, encoding and indentation; main reads and writes text as UTF-8. */
function EditorStatus(): React.JSX.Element | null {
  const caret = useEditorCaretStore((state) => state.caret)
  if (!caret) return null
  return (
    <>
      <span role="status" aria-label="Caret position">
        {caretLabel(caret)}
      </span>
      <span aria-label="Line separator">{caret.lineSeparator}</span>
      <span aria-label="File encoding">UTF-8</span>
      <span aria-label="Indentation">{caret.indent}</span>
    </>
  )
}

/** Live agent counts while any session runs; `needs input` jumps to the next waiting agent. */
function AgentSummary(): React.JSX.Element | null {
  const sessions = useAgentSessionStore((state) => state.sessions)
  const muted = useTerminalStore((state) => state.muted)
  const keymap = useKeymapStore((state) => state.shell)
  if (!sessions.some((session) => session.process !== 'exited')) return null
  const { working, needsInput } = agentSummary(sessions, muted)
  return (
    <div role="group" aria-label="Agent summary" className="flex shrink-0 items-center gap-1">
      <span className="flex items-center gap-1 px-1">
        <Activity className={cn('size-3', working > 0 && 'text-info')} aria-hidden />
        {working} working
      </span>
      <span aria-hidden>·</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            disabled={needsInput === 0}
            onClick={jumpToNextWaitingAgent}
            className={cn(
              'flex items-center gap-1 rounded-button px-1 enabled:hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              needsInput > 0 && 'text-warning'
            )}
          >
            <MessageCircle className="size-3" aria-hidden />
            {needsInput} needs input
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">
          Jump to Next Waiting Agent{' '}
          <span className="ml-1 text-tooltip-muted-foreground">
            {appShortcutLabel(keymap, 'next-waiting-agent')}
          </span>
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

export function StatusBar(): React.JSX.Element {
  const appInfo = useAppInfoStore((state) => state.appInfo)
  const error = useAppInfoStore((state) => state.error)
  const loadAppInfo = useAppInfoStore((state) => state.loadAppInfo)

  useEffect(() => {
    void loadAppInfo()
  }, [loadAppInfo])

  return (
    <footer className="type-status flex min-h-status-bar shrink-0 items-center justify-end gap-3 px-3 py-0.5">
      <div className="mr-auto flex min-w-0 items-center gap-3">
        <WorkspaceSwitcher />
        <AgentSummary />
      </div>
      <LanguageServerStatus />
      <EditorStatus />
      {error ? (
        <span role="alert" className="truncate text-error">
          Could not load app info: {error}
        </span>
      ) : (
        <span data-testid="app-info" className="truncate">
          {appInfo
            ? `Hatfield 360 v${appInfo.version} · Electron ${appInfo.electronVersion} · ${appInfo.platform}`
            : 'Loading…'}
        </span>
      )}
    </footer>
  )
}
