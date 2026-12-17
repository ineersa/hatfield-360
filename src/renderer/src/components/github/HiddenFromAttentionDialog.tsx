import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { type VisibilityEffect, useGitHubAttentionStore } from '@/state/github-attention-store'
import { currentNames, repositoryIdOf } from '../../../../shared/github-attention'
import type {
  AttentionSource,
  VisibilityRequest,
  VisibilityRule
} from '../../../../shared/github-attention-api'

/** What opened the list, given focus back when the user closes it, while it is still there. */
let opener: HTMLElement | null = null
/** The user closed the list: closing it for them (accounts changed, the view closed) moves no focus. */
let closedByUser = false

/** Opens the list of ignored items and hidden repositories from the control that has focus. */
export function openHiddenFromAttention(): void {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  closedByUser = false
  useGitHubAttentionStore.getState().setRestoring(true)
}

const closeList = (): void => {
  closedByUser = true
  useGitHubAttentionStore.getState().setRestoring(false)
}

type RestoreRow = {
  id: string
  label: string
  /** Where it is from: its name now, or the last one it was seen under. */
  detail: string
  request: VisibilityRequest
  effect: VisibilityEffect
}

const notRead = (rule: VisibilityRule): string => `${rule.name} · not in the latest read`

/** An account's rules as rows: names and titles only from what this account lists now. */
function restoreRows(source: AttentionSource): { hidden: RestoreRow[]; ignored: RestoreRow[] } {
  const { account, visibility } = source
  if (visibility.status !== 'ready') return { hidden: [], ignored: [] }
  const names = currentNames(source)
  const hidden = visibility.hidden.map((rule): RestoreRow => {
    const now = names.get(rule.id)
    // Hidden again by Undo only as listed now under the same id: never a name another repository took.
    const listed = now === undefined ? null : repositoryIdOf(source, now.name)
    return {
      id: rule.id,
      label: now?.name ?? notRead(rule),
      detail: 'Repository',
      request: { account, change: 'show', id: rule.id },
      effect: {
        title: now?.name ?? rule.name,
        done: 'Shown in Attention',
        undo:
          listed?.id === rule.id
            ? { account, change: 'hide', repository: listed.repository, id: rule.id }
            : null,
        focusAfter: null,
        report: 'list'
      }
    }
  })
  const ignored = visibility.ignored.map((rule): RestoreRow => {
    const now = names.get(rule.id)
    const key = now?.key ?? null
    return {
      id: rule.id,
      label: now?.title ?? notRead(rule),
      detail: now?.name ?? 'Item',
      request: { account, change: 'restore', id: rule.id },
      effect: {
        title: now?.title ?? rule.name,
        done: 'Restored',
        undo: key === null ? null : { account, change: 'ignore', key, id: rule.id },
        focusAfter: null,
        report: 'list'
      }
    }
  })
  return { hidden, ignored }
}

/** The list's rows, built only while it is open. */
function RestoreList({ sources }: { sources: readonly AttentionSource[] }): React.JSX.Element {
  const pending = useGitHubAttentionStore((state) => state.pending)
  const notice = useGitHubAttentionStore((state) => state.restoreNotice)
  const store = useGitHubAttentionStore.getState
  const content = useRef<HTMLDivElement>(null)
  // After a Restore, focus goes to the row now at its place, else the one before, else Close:
  // once main has answered, the rows and the end of waiting render together.
  const focusAt = useRef<number | null>(null)
  const accounts = sources.map((source) => ({ source, ...restoreRows(source) }))
  const flat = accounts.flatMap(({ hidden, ignored }) => [...hidden, ...ignored])
  const multiple = sources.length > 1
  const empty = flat.length === 0
  const unreadable = sources.some((source) => source.visibility.status !== 'ready')

  useEffect(() => {
    const at = focusAt.current
    if (pending || at === null) return
    focusAt.current = null
    const within = content.current?.closest('[role="dialog"]')
    const buttons = [...(within?.querySelectorAll<HTMLButtonElement>('[data-restore]') ?? [])]
    ;(buttons[at] ?? buttons[at - 1] ?? within?.querySelector<HTMLElement>('[data-close]'))?.focus()
  }, [pending])

  const list = (title: string, rows: readonly RestoreRow[]): React.JSX.Element | null =>
    rows.length === 0 ? null : (
      <section aria-label={title} className="flex flex-col gap-1">
        <h3 className="type-group-label">{title}</h3>
        <ul className="flex flex-col">
          {rows.map((row) => {
            const at = flat.indexOf(row)
            return (
              <li key={row.id} className="flex items-center gap-3 py-1">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{row.label}</span>
                  <span className="type-hint block truncate">{row.detail}</span>
                </span>
                <Button
                  data-restore
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  aria-label={`Restore ${row.label}`}
                  onClick={() => {
                    focusAt.current = at
                    void store().changeVisibility(row.request, row.effect)
                  }}
                >
                  Restore
                </Button>
              </li>
            )
          })}
        </ul>
      </section>
    )

  return (
    // Shrinks with the window and scrolls on its own: the title, X and Close stay in reach.
    <div ref={content} className="flex max-h-96 min-h-0 flex-col gap-4 overflow-y-auto">
      <p role="status" className="type-description text-warning empty:hidden">
        {notice}
      </p>
      {unreadable ? (
        <p className="type-description text-warning">
          The saved list can’t be read, so it can’t be shown or changed. It is
          github-attention-visibility.json in the app’s data folder.
        </p>
      ) : null}
      {empty && !unreadable ? (
        <p className="type-description">
          Nothing is ignored or hidden. Use the menu of an item or a repository to leave it out.
        </p>
      ) : null}
      {accounts.map(({ source, hidden, ignored }) =>
        hidden.length + ignored.length === 0 ? null : (
          <div
            key={`${source.account.host} ${source.account.login}`}
            className="flex flex-col gap-3"
          >
            {multiple ? (
              <p className="type-hint">
                {source.account.login} · {source.account.host}
              </p>
            ) : null}
            {list('Hidden repositories', hidden)}
            {list('Ignored items', ignored)}
          </div>
        )
      )}
    </div>
  )
}

/**
 * The items ignored and repositories hidden from Attention, by account, each with Restore. What
 * leaving them out does and doesn't do is said here.
 */
export function HiddenFromAttentionDialog({
  sources,
  returnFocus
}: {
  sources: readonly AttentionSource[]
  /** Somewhere safe in the queue, when what opened the list is gone. */
  returnFocus: () => void
}): React.JSX.Element {
  const open = useGitHubAttentionStore((state) => state.restoring)
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeList())}>
      <DialogContent
        className="max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const back = opener
          opener = null
          if (!closedByUser) return
          closedByUser = false
          if (back?.isConnected) back.focus()
          else returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Ignored and hidden</DialogTitle>
          <DialogDescription>
            These stay out of Attention on this machine, even after new activity, until restored.
            Nothing changes on GitHub or in what is tracked: security warnings still show under
            Security, and Repositories and Tasks are unchanged.
          </DialogDescription>
        </DialogHeader>
        {open ? <RestoreList sources={sources} /> : null}
        <DialogFooter>
          <Button data-close variant="outline" onClick={closeList}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
