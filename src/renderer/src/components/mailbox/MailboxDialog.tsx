import {
  Bell,
  Clock,
  CornerUpLeft,
  Mail,
  Search,
  TriangleAlert,
  Undo2,
  Users,
  X
} from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import { AgentProviderIcon } from '@/components/icons/AgentProviderIcon'
import { TextContextMenu } from '@/components/text-menu/TextContextMenu'
import { peerGroupColor, peerRelation } from '@/components/workspace/AgentSessionRows'
import { cn } from '@/lib/class-names'
import { mainErrorMessage } from '@/lib/main-error-message'
import { useAgentSessionStore } from '@/state/agent-session-store'
import { useMailboxStore } from '@/state/mailbox-store'
import type { AgentSession } from '../../../../shared/agent-api'
import { MAILBOX_LIMIT, type MailboxEntry } from '../../../../shared/mailbox-api'

/** Which mail the conversation shows: all of it, the app's notices, or the mail with one peer. */
type Correspondent = { kind: 'all' } | { kind: 'notices' } | { kind: 'peer'; name: string }

const time = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function day(at: number): string {
  const date = new Date(at)
  if (date.toDateString() === new Date().toDateString()) return 'Today'
  return date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
}

const short = (id: string): string => id.slice(0, 8)

/** The peers a message is between, besides the mailbox's owner. */
const peersOf = (entry: MailboxEntry): string[] =>
  entry.direction === 'notice' ? [] : entry.to === null ? [entry.peer] : [entry.peer, entry.to]

function shows(entry: MailboxEntry, correspondent: Correspondent, terms: string): boolean {
  if (correspondent.kind === 'notices' && entry.direction !== 'notice') return false
  if (correspondent.kind === 'peer' && !peersOf(entry).includes(correspondent.name)) return false
  if (!terms) return true
  return [entry.text, entry.peer, entry.to ?? '', entry.id].some((field) =>
    field.toLowerCase().includes(terms)
  )
}

/** A peer's mail since the app started, read again whenever main says it changed. */
function useMailbox(name: string): { entries: MailboxEntry[] | null; error: string | null } {
  const [answer, setAnswer] = useState<{
    entries: MailboxEntry[] | null
    error: string | null
  }>({ entries: null, error: null })
  useEffect(() => {
    let current = true
    const read = (): void => {
      window.desktop.readMailbox(name).then(
        (entries) => {
          if (current) setAnswer({ entries, error: null })
        },
        (error: unknown) => {
          if (current) setAnswer((was) => ({ ...was, error: mainErrorMessage(error) }))
        }
      )
    }
    read()
    const unsubscribe = window.desktop.subscribeMailboxChanges((changed) => {
      if (changed === name) read()
    })
    return () => {
      current = false
      unsubscribe()
    }
  }, [name])
  return answer
}

function PeerName({
  name,
  sessions
}: {
  name: string
  sessions: Map<string, AgentSession>
}): React.JSX.Element {
  const session = sessions.get(name)
  return <span className={session ? peerGroupColor(session) : 'text-foreground'}>{name}</span>
}

function Delivery({ entry }: { entry: MailboxEntry }): React.JSX.Element | null {
  const { delivery } = entry
  if (delivery.state === 'delivered') return null
  const queued = delivery.state === 'queued'
  const Icon = queued ? Clock : Undo2
  const reason = queued
    ? `Waiting for ${entry.direction === 'sent' ? entry.peer : 'this agent'} to start receiving`
    : delivery.reason
  return (
    <span
      title={reason}
      className={cn(
        'type-hint inline-flex items-center gap-1 rounded-component border px-1.5',
        queued
          ? 'border-warning-border bg-warning-background text-warning'
          : 'border-error-border bg-error-background text-error'
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {queued ? 'Queued' : 'Returned'}
      <span className="sr-only">: {reason}</span>
    </span>
  )
}

/** The first line of the message `entry` answers, which goes to it; a notice answers the message it reports on. */
function ReplyQuote({
  entry,
  original,
  onOriginal
}: {
  entry: MailboxEntry
  original: MailboxEntry | undefined
  onOriginal: (id: string) => void
}): React.JSX.Element | null {
  if (entry.replyTo === null) return null
  if (!original)
    return (
      <span className="type-hint flex items-center gap-1.5">
        <CornerUpLeft className="size-3.5 shrink-0" aria-hidden />
        In reply to {short(entry.replyTo)}, no longer in this mailbox
      </span>
    )
  return (
    <button
      type="button"
      onClick={() => onOriginal(original.id)}
      title="Go to the message this answers"
      className="type-hint flex max-w-full min-w-0 items-center gap-1.5 rounded-component text-left hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <CornerUpLeft className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">In reply to: </span>
      <span className="truncate">{original.text}</span>
    </button>
  )
}

function Message({
  entry,
  original,
  sessions,
  current,
  scrollRequest,
  onOriginal
}: {
  entry: MailboxEntry
  original: MailboxEntry | undefined
  sessions: Map<string, AgentSession>
  current: boolean
  /** Counts the requests to go to this message, so each one scrolls to it, also when it is already current. */
  scrollRequest: number | null
  onOriginal: (id: string) => void
}): React.JSX.Element {
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (scrollRequest !== null) ref.current?.scrollIntoView({ block: 'center' })
  }, [scrollRequest])
  const at = (
    <span className="tabular-nums" title={new Date(entry.sentAt).toLocaleString()}>
      {time(entry.sentAt)}
    </span>
  )
  const id = (
    <span className="tabular-nums" title={`Message ID ${entry.id}`}>
      {short(entry.id)}
    </span>
  )
  if (entry.direction === 'notice')
    return (
      <li
        ref={ref}
        data-text-scope
        aria-label={`Notice at ${time(entry.sentAt)}`}
        className={cn(
          'type-hint flex flex-col items-center gap-1 rounded-component px-8 py-1 text-center',
          current && 'bg-selection-inactive'
        )}
      >
        <span className="flex items-start gap-1.5">
          <Bell className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="break-words whitespace-pre-wrap">{entry.text}</span>
        </span>
        <ReplyQuote entry={entry} original={original} onOriginal={onOriginal} />
        <span className="flex items-center gap-1.5">
          {at}
          <span aria-hidden>·</span>
          {id}
        </span>
      </li>
    )
  const sent = entry.direction === 'sent'
  const copy = entry.direction === 'copy'
  return (
    <li
      ref={ref}
      data-text-scope
      aria-label={`${sent ? `Sent to ${entry.peer}` : copy ? `Copy of ${entry.peer} to ${entry.to ?? ''}` : `From ${entry.peer}`} at ${time(entry.sentAt)}`}
      className={cn('flex flex-col gap-1', sent ? 'items-end' : 'items-start')}
    >
      <span className="type-hint flex flex-wrap items-center gap-1.5">
        {sent ? (
          <>
            to <PeerName name={entry.peer} sessions={sessions} />
          </>
        ) : copy ? (
          <>
            <Users className="size-3.5" aria-hidden />
            copy · <PeerName name={entry.peer} sessions={sessions} /> →{' '}
            <PeerName name={entry.to ?? ''} sessions={sessions} />
          </>
        ) : (
          <PeerName name={entry.peer} sessions={sessions} />
        )}
        <span aria-hidden>·</span>
        {at}
        <span aria-hidden>·</span>
        {id}
        <Delivery entry={entry} />
      </span>
      <div
        className={cn(
          'flex max-w-[78%] flex-col gap-1.5 rounded-island border px-3 py-2',
          copy ? 'border-dashed' : sent ? 'bg-selection-inactive' : 'bg-island',
          current ? 'border-ring' : 'border-separator'
        )}
      >
        <ReplyQuote entry={entry} original={original} onOriginal={onOriginal} />
        <p className="type-body break-words whitespace-pre-wrap text-foreground">{entry.text}</p>
      </div>
    </li>
  )
}

function Mailbox({ name }: { name: string }): React.JSX.Element {
  const { entries, error } = useMailbox(name)
  const all = useAgentSessionStore((state) => state.sessions)
  // A closed agent keeps its mailbox name; an open one with the same name wins.
  const sessions = new Map(
    all
      .toSorted((a, b) => Number(a.peer !== null) - Number(b.peer !== null))
      .flatMap((session) => (session.mailbox ? [[session.mailbox, session] as const] : []))
  )
  const owner = sessions.get(name)
  const relation = owner ? peerRelation(owner, all)?.split(' · ').slice(1).join(' · ') : null
  const [correspondent, setCorrespondent] = useState<Correspondent>({ kind: 'all' })
  const [filter, setFilter] = useState('')
  // The message last gone to; `request` grows with each go, so going to it again scrolls again.
  const [goTo, setGoTo] = useState<{ id: string; request: number } | null>(null)
  const current = goTo?.id ?? null
  const list = useRef<HTMLOListElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const mail = entries ?? []
  const byId = new Map(mail.map((entry) => [entry.id, entry]))
  const peers = [...new Set(mail.flatMap(peersOf))]
  const correspondents: { key: string; label: string; count: number; value: Correspondent }[] = [
    { key: 'all', label: 'All mail', count: mail.length, value: { kind: 'all' } },
    ...peers.map((peer) => ({
      key: `peer:${peer}`,
      label: peer,
      count: mail.filter((entry) => peersOf(entry).includes(peer)).length,
      value: { kind: 'peer' as const, name: peer }
    })),
    {
      key: 'notices',
      label: 'App notices',
      count: mail.filter((entry) => entry.direction === 'notice').length,
      value: { kind: 'notices' }
    }
  ]
  const keyOf = (value: Correspondent): string =>
    value.kind === 'peer' ? `peer:${value.name}` : value.kind
  const selectedKey = keyOf(correspondent)
  const terms = filter.trim().toLowerCase()
  const shown = mail.filter((entry) => shows(entry, correspondent, terms))

  // New mail comes in at the bottom: follow it unless the user scrolled up to read or went to a message.
  const following = useRef(true)
  useEffect(() => {
    const element = list.current
    if (element && following.current && current === null) element.scrollTop = element.scrollHeight
  })

  const goToOriginal = (id: string): void => {
    const original = byId.get(id)
    if (original && !shows(original, correspondent, terms)) {
      setCorrespondent({ kind: 'all' })
      setFilter('')
    }
    setGoTo((was) => ({ id, request: (was?.request ?? 0) + 1 }))
  }

  const nav = useRef<HTMLElement>(null)
  const step = (by: number, moveFocus: boolean): void => {
    const index = correspondents.findIndex((each) => each.key === selectedKey)
    const nextIndex = Math.min(Math.max(index + by, 0), correspondents.length - 1)
    const next = correspondents[nextIndex]
    if (next) {
      setCorrespondent(next.value)
      setGoTo(null)
      following.current = true
      // From the list, focus follows the selection; from the filter, typing goes on.
      if (moveFocus) nav.current?.querySelectorAll('button')[nextIndex]?.focus()
    }
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        // Elsewhere (a reply quote, the conversation) the arrows scroll as usual.
        const target = event.target
        const inList = target instanceof Node && nav.current?.contains(target) === true
        if (target !== input.current && !inList) return
        event.preventDefault()
        step(event.key === 'ArrowDown' ? 1 : -1, inList)
      }}
    >
      <div className="flex items-center gap-2 border-b border-separator px-4 py-3">
        {owner ? (
          <AgentProviderIcon provider={owner.provider} className="size-4" />
        ) : (
          <Mail className="size-4 text-muted-foreground" aria-hidden />
        )}
        <Dialog.Title className="type-section-title">
          Mailbox<span className="text-muted-foreground"> · </span>
          {name}
        </Dialog.Title>
        {relation ? <span className="type-hint truncate">{relation}</span> : null}
        <Dialog.Close
          aria-label="Close mailbox"
          className="ml-auto flex size-icon-button shrink-0 items-center justify-center rounded-button text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <X className="size-4.5" aria-hidden />
        </Dialog.Close>
      </div>
      <div className="flex min-h-0 flex-1">
        <nav
          ref={nav}
          aria-label="Correspondents"
          className="flex w-52 shrink-0 flex-col gap-px overflow-y-auto border-r border-separator p-2"
        >
          {correspondents.map(({ key, label, count, value }) => {
            const session = value.kind === 'peer' ? sessions.get(value.name) : undefined
            return (
              <button
                key={key}
                type="button"
                aria-current={key === selectedKey || undefined}
                onClick={() => {
                  setCorrespondent(value)
                  setGoTo(null)
                  following.current = true
                }}
                className={cn(
                  'type-body flex h-tree-row shrink-0 items-center gap-2 rounded-component px-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  key === selectedKey ? 'bg-selection-inactive' : 'hover:bg-row-hover'
                )}
              >
                {value.kind === 'all' ? (
                  <Mail className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                ) : value.kind === 'notices' ? (
                  <Bell className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                ) : session ? (
                  <AgentProviderIcon provider={session.provider} className="size-4" />
                ) : (
                  <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    session ? peerGroupColor(session) : undefined
                  )}
                >
                  {label}
                </span>
                <span className="type-hint tabular-nums">{count}</span>
              </button>
            )
          })}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="border-b border-separator px-4 py-2.5">
            <div className="flex h-control min-w-0 items-center gap-2.5 rounded-button border border-input-border bg-input px-2.5 focus-within:border-ring">
              <Search className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
              <input
                ref={input}
                type="text"
                aria-label="Filter mail"
                placeholder="Filter by text, peer or message ID"
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value)
                  setGoTo(null)
                }}
                className="type-body min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
              />
            </div>
          </div>
          {error !== null && entries === null ? (
            <div role="status" className="flex flex-col items-center gap-2 px-8 py-12 text-center">
              <TriangleAlert className="size-5 text-error" aria-hidden />
              <p className="type-section-title">Couldn&apos;t read the mailbox</p>
              <p className="type-description max-w-md break-words">{error}</p>
            </div>
          ) : entries === null ? null : shown.length === 0 ? (
            <div role="status" className="flex flex-col items-center gap-2 px-8 py-12 text-center">
              <Mail className="size-5 text-muted-foreground" aria-hidden />
              <p className="type-section-title">
                {mail.length === 0 ? 'No mail yet' : 'No mail matches'}
              </p>
              <p className="type-description max-w-md">
                {mail.length === 0
                  ? `Messages ${name} sends or receives from now on appear here.`
                  : 'Try other words, or pick All mail.'}
              </p>
            </div>
          ) : (
            <ol
              ref={list}
              aria-label="Mail"
              onScroll={(event) => {
                const element = event.currentTarget
                following.current =
                  element.scrollHeight - element.scrollTop - element.clientHeight < 8
              }}
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4"
            >
              {shown.map((entry, index) => {
                const previous = shown[index - 1]
                const newDay = !previous || day(previous.sentAt) !== day(entry.sentAt)
                return (
                  <MessageWithDay key={entry.id} label={newDay ? day(entry.sentAt) : null}>
                    <Message
                      entry={entry}
                      original={entry.replyTo === null ? undefined : byId.get(entry.replyTo)}
                      sessions={sessions}
                      current={entry.id === current}
                      scrollRequest={entry.id === current ? (goTo?.request ?? null) : null}
                      onOriginal={goToOriginal}
                    />
                  </MessageWithDay>
                )
              })}
            </ol>
          )}
        </div>
      </div>
      <div className="type-hint flex items-center gap-4 border-t border-separator px-4 py-2">
        <span className="truncate">
          Mail since the app started · latest {MAILBOX_LIMIT} per agent
        </span>
        <span className="flex-1" />
        <span className="whitespace-nowrap">↑↓ correspondent · Esc close</span>
      </div>
    </div>
  )
}

function MessageWithDay({
  label,
  children
}: {
  label: string | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {label === null ? null : (
        <li aria-hidden className="type-hint text-center">
          {label}
        </li>
      )}
      {children}
    </>
  )
}

/** One agent's mail: what it sent, received and was copied, and the app's notices to it. */
export function MailboxDialog(): React.JSX.Element {
  const name = useMailboxStore((state) => state.name)
  const close = useMailboxStore((state) => state.close)
  return (
    <Dialog.Root open={name !== null} onOpenChange={(open) => (open ? null : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50" />
        {/* Its own text menu: the app's is outside the dialog's focus trap. */}
        <TextContextMenu>
          <Dialog.Content
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              // The filter input focuses itself.
              event.preventDefault()
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              useMailboxStore.getState().returnFocus?.focus()
            }}
            className="fixed top-[4vh] left-1/2 z-50 flex max-h-[92vh] w-[min(100rem,calc(100vw-4rem))] -translate-x-1/2 flex-col overflow-hidden rounded-popup border border-dialog-border bg-dialog shadow-lg outline-none"
          >
            {name === null ? null : <Mailbox key={name} name={name} />}
          </Dialog.Content>
        </TextContextMenu>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
