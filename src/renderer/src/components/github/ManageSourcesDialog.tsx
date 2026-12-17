import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { agoText } from '@/lib/elapsed-time'
import { useGitHubAttentionStore } from '@/state/github-attention-store'
import type {
  AttentionSource,
  IncomingRepository,
  PinResult
} from '../../../../shared/github-attention-api'

const quoted = (names: readonly string[]): string => names.map((name) => `“${name}”`).join(', ')

/** How the repository's tasks are told from incoming issues, as last read. */
function evidenceLine(each: IncomingRepository, now: number): string {
  const read =
    each.readAt === null ? 'Not read yet' : `Read ${agoText(Date.parse(each.readAt), now)}`
  const { evidence } = each
  if (each.excluded !== null)
    return `${each.excluded === 'archived' ? 'Archived' : 'Issues are off'}: its issues aren’t read`
  const how =
    evidence === null
      ? each.readAt === null
        ? null
        : 'no open issues'
      : evidence.kind === 'none'
        ? 'no workflow field: its recent issues are incoming'
        : evidence.kind === 'fields'
          ? `tasks are those with a value in ${quoted(evidence.names)}${
              evidence.unmapped.length > 0
                ? `; ${quoted(evidence.unmapped)} also holds the workflow’s stages, so issues with a value in it may be tasks`
                : ''
            }`
          : evidence.kind === 'unmapped'
            ? `${quoted(evidence.names)} holds the workflow’s stages but isn’t named: issues with a value in it may be tasks`
            : evidence.message
  return [read, how, each.partial ? 'more recent issues than were read' : null]
    .filter((part) => part !== null)
    .join(' · ')
}

const resultMessage = (result: PinResult | null): string | null =>
  result === null || result.status === 'done'
    ? null
    : result.status === 'invalid'
      ? result.message
      : 'gh doesn’t confirm this account now; refresh, then try again.'

function AccountSources({
  source,
  workspace,
  now
}: {
  source: AttentionSource
  workspace: readonly string[]
  now: number
}): React.JSX.Element {
  const pin = useGitHubAttentionStore((state) => state.pin)
  const [repository, setRepository] = useState('')
  const [field, setField] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { account, incoming } = source
  const change = async (name: string, named: string | null, pinned: boolean): Promise<boolean> => {
    setBusy(true)
    const result = await pin(account, name, named, pinned)
    setBusy(false)
    setMessage(resultMessage(result))
    return result?.status === 'done'
  }
  const tracked = new Set(incoming.repositories.map((each) => each.repository.toLowerCase()))
  // A pinned one is listed with the tracked ones, where its pin can be taken off.
  const skipped = incoming.owned.filter(
    (each) => (each.archived || !each.issuesEnabled) && !tracked.has(each.repository.toLowerCase())
  )
  const prefix = `${account.host}/`
  const untrackedWorkspace = workspace.flatMap((name) =>
    name.toLowerCase().startsWith(prefix) && !tracked.has(name.slice(prefix.length).toLowerCase())
      ? [name.slice(prefix.length)]
      : []
  )
  // Where the account's open pull requests go: upstream repositories, once each.
  const contributions = [
    ...new Map(
      source.items.flatMap((item) =>
        item.kind === 'pull-request' &&
        !tracked.has(item.repository.toLowerCase()) &&
        !untrackedWorkspace.some((name) => name.toLowerCase() === item.repository.toLowerCase())
          ? [[item.repository.toLowerCase(), item.repository] as const]
          : []
      )
    ).values()
  ].toSorted((a, b) => a.localeCompare(b))
  const untracked = [
    { title: 'In this workspace, not tracked', names: untrackedWorkspace },
    { title: 'Your pull requests’ repositories, not tracked', names: contributions }
  ]
  return (
    <section
      aria-label={`${account.login} on ${account.host}`}
      className="flex min-h-0 flex-col gap-3"
    >
      <h3 className="type-section-title">
        {account.login} · {account.host}
      </h3>
      <p className="type-description">
        Incoming issues are read from the repositories you own that have issues on, forks included,
        and from those you pin. Archived repositories and those with issues off are left out.
        {incoming.ownedTotal > incoming.owned.length
          ? ` Only the ${incoming.owned.length} most recently updated of your ${incoming.ownedTotal} repositories were read.`
          : ''}
      </p>
      <ul aria-label="Tracked repositories" className="flex flex-col border-t border-separator">
        {incoming.repositories.map((each) => {
          const unmapped =
            each.evidence?.kind === 'unmapped'
              ? each.evidence.names
              : each.evidence?.kind === 'fields'
                ? each.evidence.unmapped
                : []
          // A pin names one field: naming another would replace it, so that is left to the form.
          const replaces = each.pinnedField !== null && unmapped.length > 0
          return (
            <li
              key={each.repository}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-separator py-2"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">
                  {each.repository}
                  <span className="type-hint">
                    {each.owned ? ' · owned' : ''}
                    {each.pinned ? ' · pinned' : ''}
                    {each.pinnedField === null ? '' : ` · workflow field “${each.pinnedField}”`}
                  </span>
                </span>
                <span className="type-description">{evidenceLine(each, now)}</span>
                {each.problem === null ? null : (
                  <span className="type-description text-error">{each.problem}</span>
                )}
                {replaces ? (
                  <span className="type-description">
                    Its pin names “{each.pinnedField}”; to name another field instead, pin it again
                    below with that field.
                  </span>
                ) : null}
              </span>
              {(replaces ? [] : unmapped).map((name) => (
                <Button
                  key={name}
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void change(each.repository, name, true)}
                >
                  Name “{name}” as its workflow field
                </Button>
              ))}
              {each.pinned ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void change(each.repository, null, false)}
                >
                  Unpin
                </Button>
              ) : null}
            </li>
          )
        })}
      </ul>
      {untracked.map(({ title, names }) =>
        names.length === 0 ? null : (
          <section key={title} aria-label={title} className="flex flex-col">
            <h4 className="type-group-label">{title}</h4>
            <ul className="flex flex-col">
              {names.map((name) => (
                <li key={name} className="flex items-center gap-3 py-1">
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void change(name, null, true)}
                  >
                    Pin
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )
      )}
      {skipped.length > 0 ? (
        <details className="type-description">
          <summary className="cursor-default rounded-component focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {skipped.length} owned {skipped.length === 1 ? 'repository' : 'repositories'} left out
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            {skipped.map((each) => (
              <li key={each.repository}>
                {each.repository} · {each.archived ? 'archived' : 'issues off'}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <form
        aria-label="Pin a repository"
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void change(repository.trim(), field === '' ? null : field, true).then((done) => {
            if (!done) return
            setRepository('')
            setField('')
          })
        }}
      >
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="type-hint">Repository</span>
          <Input
            value={repository}
            placeholder="owner/repo"
            spellCheck={false}
            onChange={(event) => setRepository(event.target.value)}
          />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="type-hint">Workflow field, if it has one</span>
          <Input
            value={field}
            placeholder="Exact field name"
            spellCheck={false}
            onChange={(event) => setField(event.target.value)}
          />
        </label>
        <Button type="submit" size="sm" disabled={busy || repository.trim() === ''}>
          Pin
        </Button>
      </form>
      {message === null ? null : (
        <p role="alert" className="type-description text-error">
          {message}
        </p>
      )}
    </section>
  )
}

/**
 * Which repositories incoming issues are read from, per signed-in account: owned ones as found,
 * pins added and removed here, and how each repository's tasks are told apart.
 */
export function ManageSourcesDialog({
  open,
  onOpenChange,
  sources,
  workspace,
  returnFocus
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Focuses what opened it as it closes: it has no trigger of its own to go back to. */
  returnFocus: () => void
  /** The accounts the panel shows: on Repositories, only those its read confirms. */
  sources: readonly AttentionSource[]
  workspace: readonly string[]
}): React.JSX.Element {
  const now = useGitHubAttentionStore((state) => state.now)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-3xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Sources of incoming issues</DialogTitle>
          <DialogDescription>
            Pins stay on this machine. An issue with a value in a repository’s workflow field is a
            task and stays out of Attention.
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-6 overflow-y-auto">
          {sources.length === 0 ? (
            <p className="type-description">Sign in to GitHub with gh to track repositories.</p>
          ) : (
            sources.map((source) => (
              <AccountSources
                key={`${source.account.host} ${source.account.login}`}
                source={source}
                workspace={workspace}
                now={now}
              />
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
