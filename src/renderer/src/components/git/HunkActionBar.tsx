import { Check, Copy, MessageCircleQuestion } from 'lucide-react'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/class-names'
import { countedNoun } from '@/lib/counted-noun'
import { mainErrorMessage } from '@/lib/main-error-message'
import { useChatStore } from '@/state/chat-store'
import { type HunkTab, hunkTerminalOf } from '@/state/hunk-tab-store'
import { notify } from '@/state/notification-store'
import type { HunkPlace, HunkSessionView } from '../../../../shared/source-control-api'

const NO_SESSION = 'No hunk session yet'
/** How many times a just-started hunk is looked for, half a second apart. */
const STARTUP_READS = 20

const failed = (title: string) => (error: unknown) =>
  notify({ severity: 'error', title, body: mainErrorMessage(error) })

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

/** "a.ts · hunk 2 of 5 · lines 12–30": which hunk Ask in Chat asks about. */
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
    return { text: `${where} · ${countedNoun(view.questions, 'question')}`, title }
  return {
    text: `${where} · ${view.reason === 'No ? questions in this hunk' ? 'no ? notes: start a note with ? to ask' : (view.reason ?? '')}`,
    title
  }
}

async function askInChat(tab: HunkTab): Promise<void> {
  const terminalId = hunkTerminalOf(tab.id)
  if (terminalId === undefined) return
  const ask = await window.desktop.askAboutHunk(terminalId).catch((error: unknown) => {
    failed("Couldn't read hunk's notes")(error)
    return null
  })
  if (ask === null) return
  if (ask.status === 'none') {
    notify({ severity: 'info', title: 'Nothing to ask', body: `${ask.reason}.` })
    return
  }
  useChatStore.getState().ask(tab.root, ask.prompt)
}

/**
 * Over every hunk tab: asking a chat about the `?` notes in the hunk selected in hunk, named so
 * it's clear which, and copying the session ID for an agent already on the code. `children` are
 * the tab kind's own actions (a pull request's GitHub ones).
 */
export function HunkActionBar({
  tab,
  started,
  nudge,
  children
}: {
  tab: HunkTab
  /** hunk's terminal is up. */
  started: boolean
  /** Changes when the user acted in hunk, which may have moved its selection. */
  nudge: number
  children?: ReactNode
}): React.JSX.Element {
  const [view, reread] = useHunkSession(tab, started, nudge)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const done = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(done)
  }, [copied])

  const session = view !== 'reading' && view.session !== null ? view.session : null
  const questions = view !== 'reading' && view.session !== null ? view.questions : 0
  const status = askStatus(view)
  const copy = () => {
    if (session === null) return
    void window.desktop
      .writeTerminalClipboard(session)
      .then(() => setCopied(true))
      .catch(failed("Couldn't copy"))
  }
  return (
    <div
      className="flex h-status-bar shrink-0 items-center gap-1 bg-island px-2 text-foreground"
      onPointerEnter={() => void reread()}
    >
      <Button
        variant={questions > 0 ? 'secondary' : 'ghost'}
        size="xs"
        disabled={questions === 0}
        onClick={() => void askInChat(tab)}
      >
        <MessageCircleQuestion aria-hidden />
        Ask in Chat
      </Button>
      <span
        data-testid="hunk-ask-status"
        className={cn(
          'min-w-0 flex-1 truncate type-hint',
          questions > 0 ? 'text-foreground' : 'text-muted-foreground'
        )}
        title={status.title || status.text}
      >
        {status.text}
      </span>
      <Button
        variant="ghost"
        size="xs"
        disabled={session === null}
        title={session ?? undefined}
        onClick={copy}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Copied' : 'Copy Session ID'}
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
