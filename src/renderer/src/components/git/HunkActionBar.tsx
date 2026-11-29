import { Check, Copy, MessageCircleQuestion } from 'lucide-react'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { countedNoun } from '@/lib/counted-noun'
import { appShortcutLabel } from '@/lib/keymap-match'
import { useHunkQuestionsStore } from '@/state/hunk-questions-store'
import { type HunkTab, hunkTerminalOf } from '@/state/hunk-tab-store'
import { useKeymapStore } from '@/state/keymap-store'
import type { HunkPlace, HunkSessionView } from '../../../../shared/source-control-api'

const NO_SESSION = 'No hunk session yet'
/** How many times a just-started hunk is looked for, half a second apart. */
const STARTUP_READS = 20

/** The tab's hunk session as last read; read again whenever the user may have moved in hunk. */
function useHunkSession(
  tab: HunkTab,
  started: boolean,
  nudge: number
): [HunkSessionView | 'reading', () => Promise<HunkSessionView | null>] {
  const [view, setView] = useState<HunkSessionView | 'reading'>('reading')
  const reads = useRef(0)
  const read = useCallback((): Promise<HunkSessionView | null> => {
    const terminalId = hunkTerminalOf(tab.id)
    if (terminalId === undefined) return Promise.resolve(null)
    const id = ++reads.current
    return window.desktop
      .hunkSession(terminalId)
      .catch((): HunkSessionView => ({ session: null }))
      .then((next) => {
        if (id === reads.current) setView(next)
        return next
      })
  }, [tab.id])
  // hunk registers its session a moment after it starts: read until it's there, for a while.
  useEffect(() => {
    if (!started) return undefined
    let tries = 0
    let retry: number | undefined
    const attempt = () =>
      void read().then((next) => {
        if (next?.session === null && ++tries < STARTUP_READS)
          retry = window.setTimeout(attempt, 500)
      })
    attempt()
    return () => window.clearTimeout(retry)
  }, [started, read])
  // hunk moves its selection on a key or click; reading once it has settled shows where it went.
  useEffect(() => {
    if (!started || nudge === 0) return undefined
    const settle = window.setTimeout(() => void read(), 250)
    return () => window.clearTimeout(settle)
  }, [started, nudge, read])
  return [view, read]
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** A button's key, shown on it so it's learnt at a glance. */
const ShortcutHint = ({ shortcut }: { shortcut: string }) =>
  shortcut === '' ? null : <span className="opacity-70">({shortcut})</span>

/** "a.ts · hunk 2 of 5 · lines 12–30": which hunk Ask Agent asks about. */
function placeText(place: HunkPlace): string {
  const of = place.hunkCount === null ? '' : ` of ${place.hunkCount}`
  const lines =
    place.lines === null
      ? ''
      : place.lines[0] === place.lines[1]
        ? ` · line ${place.lines[0]}`
        : ` · lines ${place.lines[0]}–${place.lines[1]}`
  return `${fileName(place.filePath)} · hunk ${place.hunkIndex + 1}${of}${lines}`
}

/** What the bar says about the selected hunk, and whether that's a reason Ask can't run. */
function askStatus(view: HunkSessionView | 'reading'): { text: string; title: string } {
  if (view === 'reading') return { text: 'Reading hunk’s session…', title: '' }
  if (view.session === null)
    return { text: NO_SESSION, title: 'Copy and Ask work once hunk has a review session.' }
  if (view.hunk === null) return { text: view.reason ?? 'No hunk selected', title: '' }
  const where = placeText(view.hunk)
  const title = `${view.hunk.filePath}, hunk ${view.hunk.hunkIndex + 1}`
  if (view.questions > 0)
    return { text: `${where} · ${countedNoun(view.questions, 'note')}`, title }
  return {
    text: `${where} · ${view.reason ?? ''}`,
    title
  }
}

/**
 * Over every hunk tab: which hunk hunk has selected, asking an agent about the notes in it
 * (answered in hunk, as replies), and copying the session ID for an agent already on the code.
 * `children` are the tab kind's own actions (a pull request's GitHub ones).
 */
export function HunkActionBar({
  tab,
  started,
  shown,
  nudge,
  children
}: {
  tab: HunkTab
  /** hunk's terminal is up. */
  started: boolean
  /** The tab is on screen. */
  shown: boolean
  /** Changes when the user acted in hunk, which may have moved its selection. */
  nudge: number
  children?: ReactNode
}): React.JSX.Element {
  const answering = useHunkQuestionsStore((state) => state.answering.has(tab.id))
  const copied = useHunkQuestionsStore((state) => state.copied.has(tab.id))
  const askKey = useKeymapStore((state) => appShortcutLabel(state.shell, 'hunk-ask-agent'))
  const copyKey = useKeymapStore((state) => appShortcutLabel(state.shell, 'hunk-copy-session-id'))
  const [view, reread] = useHunkSession(tab, started, nudge)
  // Shown again: hunk may have moved or got notes meanwhile (Show in hunk, a note from the editor).
  useEffect(() => {
    if (started && shown) void reread()
  }, [started, shown, reread])
  // Answers have just landed in hunk: the hunk's questions are answered now.
  useEffect(() => {
    if (!answering) void reread()
  }, [answering, reread])

  const session = view !== 'reading' && view.session !== null ? view.session : null
  const questions = view !== 'reading' && view.session !== null ? view.questions : 0
  const status = askStatus(view)
  return (
    <div
      className="flex h-status-bar shrink-0 items-center gap-1 bg-island px-2 text-foreground"
      onPointerEnter={() => void reread()}
    >
      <span
        data-testid="hunk-ask-status"
        className={cn(
          'min-w-0 flex-1 truncate type-hint',
          questions > 0 || answering ? 'text-foreground' : 'text-muted-foreground'
        )}
        title={status.title || status.text}
      >
        {answering ? `Asking the agent about ${countedNoun(questions, 'note')}…` : status.text}
      </span>
      <Button
        variant={questions > 0 && !answering ? 'default' : 'outline'}
        size="xs"
        disabled={questions === 0 || answering}
        title="Answers land in hunk as replies under your notes"
        onClick={() => void useHunkQuestionsStore.getState().askAgent(tab.id)}
      >
        {answering ? (
          <Spinner className="size-3" aria-hidden />
        ) : (
          <MessageCircleQuestion aria-hidden />
        )}
        {answering ? 'Asking…' : 'Ask Agent'}
        <ShortcutHint shortcut={askKey} />
      </Button>
      <Button
        variant="outline"
        size="xs"
        disabled={session === null}
        title={session ?? 'Copy Session ID'}
        onClick={() => void useHunkQuestionsStore.getState().copySessionId(tab.id)}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Copied' : 'Copy Session ID'}
        <ShortcutHint shortcut={copyKey} />
      </Button>
      {children ? (
        <>
          <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-1/2" />
          {children}
        </>
      ) : null}
    </div>
  )
}
