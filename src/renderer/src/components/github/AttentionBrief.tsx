import { ScrollText, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { countedNoun } from '@/lib/counted-noun'
import { agoText } from '@/lib/elapsed-time'
import { type BriefPhase, useGitHubBriefStore } from '@/state/github-brief-store'
import type { BriefItem, BriefPreview } from '../../../../shared/github-brief-api'
import { reasonLabel } from './AttentionRow'

/** Brief me, where focus goes back when the brief closes. */
const briefButton: { current: HTMLButtonElement | null } = { current: null }

/** Starts a brief of the visible Needs you items: it only shows what would be sent. */
export function BriefButton({ onBrief }: { onBrief: () => void }): React.JSX.Element {
  const phase = useGitHubBriefStore((state) => state.phase)
  const busy = phase.kind === 'preparing' || phase.kind === 'running'
  return (
    <Button ref={briefButton} size="sm" variant="outline" disabled={busy} onClick={onBrief}>
      <ScrollText aria-hidden />
      {/* Its icon alone where the Attention header is narrow; the name stays. */}
      <span className="sr-only @lg:not-sr-only">Brief me</span>
    </Button>
  )
}

/** By kind, so a kind this file doesn't name yet still reads as an item. */
const KIND_NAMES: Readonly<Record<string, string>> = {
  'pull-request': 'Pull request',
  issue: 'Issue'
}

const agentName = ({ provider, model, effort }: BriefPreview): string =>
  `${provider} (${model || 'its default model'}${effort ? `, ${effort} effort` : ''})`

const itemName = (item: Pick<BriefItem, 'repository' | 'number'>): string =>
  `${item.repository}#${item.number}`

/** One item exactly as it would be sent. */
function SentItem({ item }: { item: BriefItem }): React.JSX.Element {
  return (
    <li className="flex min-w-0 flex-col gap-0.5 border-t border-separator py-1.5 first:border-t-0">
      <span className="type-hint">
        {itemName(item)} · {KIND_NAMES[item.kind] ?? 'Item'} · {reasonLabel(item.reason)}
        {item.activityOn ? ` · ${item.activityOn}` : ''}
      </span>
      <span className="break-words">{item.title}</span>
      {item.quote === null ? null : (
        <span className="type-description break-words">
          {item.quote.author}: {item.quote.text}
        </span>
      )}
    </li>
  )
}

/**
 * The brief above the queue: what would be sent and to which agent, the agent at work, its points
 * with their sources, or why there is none. Closing it leaves the queue as it was.
 */
export function AttentionBrief({
  basis,
  now,
  present,
  onBrief,
  onReveal,
  onCloseFocus
}: {
  /** The basis of the visible Needs you items now: a brief of another one is out of date. */
  basis: string
  now: number
  /** Whether the queue still has the item. */
  present: (key: string) => boolean
  /** Prepares a new brief of what is visible now. */
  onBrief: () => void
  /** Shows the item in the queue, expanded and focused. */
  onReveal: (key: string) => void
  /** Fallback focus target on explicit close when Brief me will unmount. */
  onCloseFocus?: (() => void) | undefined
}): React.JSX.Element | null {
  const phase = useGitHubBriefStore((state) => state.phase)
  const card = useRef<HTMLElement>(null)
  const store = useGitHubBriefStore.getState

  // A new step takes focus while the user is with the brief (on Brief me, in the card, or nowhere),
  // never from a row or the search they moved to while the agent worked.
  useEffect(() => {
    const at = document.activeElement
    const withBrief =
      at === null ||
      at === document.body ||
      at === briefButton.current ||
      (card.current?.contains(at) ?? false)
    if (phase.kind !== 'closed' && withBrief) card.current?.focus()
  }, [phase.kind])

  if (phase.kind === 'closed') return null

  const close = (): void => {
    store().close()
    if (onCloseFocus) onCloseFocus()
    else briefButton.current?.focus()
  }
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-labelledby="attention-brief-title"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        close()
      }}
      className="flex flex-col gap-2 rounded-banner border border-info-border bg-info-background px-3 py-2 focus-visible:outline-none"
    >
      <div className="flex items-start gap-2">
        <h2 id="attention-brief-title" className="type-section-title min-w-0 flex-1">
          {title(phase)}
        </h2>
        <Button size="icon-xs" variant="ghost" aria-label="Close brief" onClick={close}>
          <X aria-hidden />
        </Button>
      </div>
      <Body phase={phase} basis={basis} now={now} present={present} onReveal={onReveal} />
      <div className="flex flex-wrap gap-2">
        {phase.kind === 'confirm' ? (
          <>
            <Button size="sm" onClick={() => void store().send()}>
              Send to {phase.preview.provider}
            </Button>
            <Button size="sm" variant="outline" onClick={close}>
              Cancel
            </Button>
          </>
        ) : phase.kind === 'running' || phase.kind === 'preparing' ? (
          <Button size="sm" variant="outline" onClick={close}>
            Stop
          </Button>
        ) : phase.kind === 'done' || phase.kind === 'failed' ? (
          <Button size="sm" variant="outline" onClick={onBrief}>
            Brief again
          </Button>
        ) : null}
      </div>
    </section>
  )
}

const TITLES: Record<Exclude<BriefPhase['kind'], 'closed' | 'confirm'>, string> = {
  preparing: 'Preparing the brief',
  empty: 'Nothing to brief',
  running: 'Writing the brief',
  done: 'Brief',
  failed: 'No brief'
}

const title = (phase: Exclude<BriefPhase, { kind: 'closed' }>): string =>
  phase.kind === 'confirm'
    ? `Send ${countedNoun(phase.preview.items.length, 'item')} to ${agentName(phase.preview)}?`
    : TITLES[phase.kind]

function Body({
  phase,
  basis,
  now,
  present,
  onReveal
}: {
  phase: Exclude<BriefPhase, { kind: 'closed' }>
  basis: string
  now: number
  present: (key: string) => boolean
  onReveal: (key: string) => void
}): React.JSX.Element {
  switch (phase.kind) {
    case 'preparing':
      return (
        <p role="status" className="type-description flex items-center gap-2">
          <Spinner className="size-4" aria-hidden /> Taking what Needs you shows; nothing is sent
          yet.
        </p>
      )
    case 'empty':
      return (
        <p role="status" className="type-description">
          Nothing under Needs you here can be briefed. Open Needs you, or change the scope, the
          kinds shown or the search. Unconfirmed issues are never sent.
        </p>
      )
    case 'confirm': {
      const { preview } = phase
      return (
        <>
          <p className="type-description">
            Only the items below are sent, exactly as listed, including any from private
            repositories. Links, checks, local paths and your GitHub sign-in are not sent. The agent
            runs once in a temporary session, without tools, and changes nothing.
            {preview.omitted > 0
              ? ` ${countedNoun(preview.omitted, 'more item')} under Needs you ${preview.omitted === 1 ? 'is' : 'are'} not sent: a brief covers the ${preview.items.length} most pressing.`
              : ''}
            {preview.unconfirmed > 0
              ? ` ${countedNoun(preview.unconfirmed, 'unconfirmed issue')} under Needs you ${preview.unconfirmed === 1 ? 'is' : 'are'} not sent: the latest read didn’t see ${preview.unconfirmed === 1 ? 'it' : 'them'}.`
              : ''}
            {preview.unresolved > 0
              ? ` ${countedNoun(preview.unresolved, 'item')} under Needs you ${preview.unresolved === 1 ? 'is' : 'are'} not sent: read before this version of the app, ${preview.unresolved === 1 ? 'it' : 'they'} can’t be checked against what you ignored or hid. Refresh to include ${preview.unresolved === 1 ? 'it' : 'them'}.`
              : ''}
          </p>
          <ol aria-label="What would be sent" className="flex flex-col">
            {preview.items.map((item) => (
              <SentItem key={item.ref} item={item} />
            ))}
          </ol>
        </>
      )
    }
    case 'running':
      return (
        <p role="status" className="type-description flex items-center gap-2">
          <Spinner className="size-4" aria-hidden /> {agentName(phase.preview)} is writing the brief
          of {countedNoun(phase.preview.items.length, 'item')}.
        </p>
      )
    case 'failed':
      return (
        <p role="alert" className="type-description">
          {phase.message}
        </p>
      )
  }
  const { preview, points } = phase
  const byKey = new Map(preview.items.map((item) => [item.key, item]))
  return (
    <>
      <p className="type-hint">
        {agentName(preview)}, from the queue read{' '}
        {preview.readAt ? agoText(Date.parse(preview.readAt), now) : 'earlier'}. It can be wrong:
        check the items.
      </p>
      {basis === preview.basis ? null : (
        <p role="status" className="type-description">
          The queue changed since this brief, so it may be out of date.
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {points.map((point) => (
          <li key={`${point.sources.join(' ')} ${point.text}`} className="flex flex-col gap-1">
            <p className="break-words">{point.text}</p>
            <div className="flex flex-wrap gap-1">
              {point.sources.map((key) => {
                const item = byKey.get(key)
                if (item === undefined) return null
                const name = itemName(item)
                return (
                  <Button
                    key={key}
                    size="xs"
                    variant="outline"
                    disabled={!present(key)}
                    aria-label={`Show ${name}`}
                    title={present(key) ? item.title : 'No longer in the queue'}
                    onClick={() => onReveal(key)}
                  >
                    {name.slice(name.indexOf('/') + 1)}
                  </Button>
                )
              })}
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}
