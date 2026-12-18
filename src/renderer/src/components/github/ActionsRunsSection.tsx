import {
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleHelp,
  CircleMinus,
  CircleSlash,
  CircleX,
  ExternalLink,
  RefreshCw
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/class-names'
import { agoText } from '@/lib/elapsed-time'
import {
  actionsOwner,
  type JobsView,
  type RunFilter,
  useRepositoryActionsStore
} from '@/state/repository-actions-store'
import { Choice } from './Choice'
import { Notice } from './Notice'
import { openLink } from './RepositoryActions'
import {
  ACTIONS_JOBS_READ,
  ACTIONS_PAGES_READ,
  ACTIONS_RUNS_PAGE,
  type ActionsGap,
  type ActionsProblem,
  type ActionsRefusal,
  type ActionsRun,
  type ActionsState
} from '../../../../shared/repository-actions-api'
import type { OverviewRow } from '../../../../shared/repository-overview'

const STATES: Record<ActionsState, { label: string; Icon: typeof CircleCheck; tone: string }> = {
  failed: { label: 'Failed', Icon: CircleX, tone: 'text-error' },
  'action-required': { label: 'Action required', Icon: CircleHelp, tone: 'text-warning' },
  cancelled: { label: 'Cancelled', Icon: CircleSlash, tone: 'text-muted-foreground' },
  running: { label: 'Running', Icon: CircleDot, tone: 'text-link' },
  waiting: { label: 'Waiting', Icon: CircleDashed, tone: 'text-warning' },
  queued: { label: 'Queued', Icon: CircleDashed, tone: 'text-muted-foreground' },
  stale: { label: 'Stale', Icon: CircleHelp, tone: 'text-muted-foreground' },
  neutral: { label: 'Neutral', Icon: CircleMinus, tone: 'text-muted-foreground' },
  skipped: { label: 'Skipped', Icon: CircleMinus, tone: 'text-muted-foreground' },
  passed: { label: 'Passed', Icon: CircleCheck, tone: 'text-success' }
}

const FILTERS: readonly { value: RunFilter; label: string }[] = [
  { value: 'all', label: 'All runs read' },
  { value: 'failed', label: 'Failed' },
  { value: 'active', label: 'Queued, waiting or running' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'passed', label: 'Passed' }
]

const IN_FILTER: Record<RunFilter, (state: ActionsState) => boolean> = {
  all: () => true,
  failed: (state) => state === 'failed',
  active: (state) => state === 'queued' || state === 'waiting' || state === 'running',
  cancelled: (state) => state === 'cancelled',
  passed: (state) => state === 'passed'
}

const REFUSALS: Record<ActionsRefusal, string> = {
  'no-gh': 'gh wasn’t found: runs can’t be read.',
  'signed-out': 'gh isn’t signed in: runs can’t be read.',
  'accounts-failed': 'Which accounts gh is signed in to couldn’t be read: runs weren’t read.',
  account: 'gh doesn’t confirm this repository’s account now: its runs aren’t read.',
  'not-tracked':
    'Runs are read only for repositories you track, not archived ones: this one isn’t among them now.',
  archived: 'GitHub reports this repository archived: its runs aren’t read.'
}

const PROBLEMS: Record<ActionsProblem, string> = {
  'cannot-read':
    'GitHub didn’t show this repository’s runs to the signed-in account: it may have no access, or the repository was renamed, moved or deleted.',
  moved:
    'GitHub names this repository otherwise now (renamed or moved): nothing is shown under the old name. Refresh the repositories to follow it.',
  'rate-limited': 'GitHub’s rate limit is used up: runs weren’t read.',
  offline: 'GitHub could not be reached: runs weren’t read.',
  failed: 'The runs couldn’t be read.',
  'unknown-form': 'GitHub answered in a form this app doesn’t know: nothing of it is shown.',
  changed:
    'The account, the repositories read or this page changed while the runs were read: nothing read is shown.'
}

const GAPS: Record<ActionsGap, string> = {
  drift:
    'Runs started or were rerun while pages were read: some may be missing here, and one listed twice shows once.',
  malformed: 'Some runs were in a form this app doesn’t know and are left out.',
  limit: `GitHub lists more runs than the ${ACTIONS_RUNS_PAGE * ACTIONS_PAGES_READ} read here: older ones are only on GitHub.`
}

const ERROR = 'The repository’s Actions runs couldn’t be read.'

function StateLabel({ state }: { state: ActionsState }): React.JSX.Element {
  const { Icon, tone, label } = STATES[state]
  return (
    <span className={cn('flex shrink-0 items-center gap-1.5', tone)}>
      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      {label}
    </span>
  )
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** A run's jobs, read on demand at the attempt listed: those that didn't pass, the rest counted. */
function Jobs({
  run,
  jobs
}: {
  run: ActionsRun
  jobs: JobsView | undefined
}): React.JSX.Element | null {
  if (jobs?.status === 'reading')
    return (
      <p className="type-description flex items-center gap-2">
        <Spinner className="size-4" aria-hidden /> Reading the jobs of attempt {run.attempt}…
      </p>
    )
  // Not asked for: a newer attempt replaced the one opened, which closed it.
  if (jobs === undefined) return null
  if (jobs.status === 'error') return <p className="type-description text-error">{ERROR}</p>
  if (jobs.status === 'busy')
    return (
      <p className="type-description">Another read of this page was under way: open it again.</p>
    )
  if (jobs.status === 'not-listed')
    return (
      <p className="type-description text-warning">
        A newer attempt of this run was listed since: Refresh to read its jobs.
      </p>
    )
  const notPassed = jobs.jobs.filter(
    (job) => job.state !== 'passed' && job.state !== 'skipped' && job.state !== 'neutral'
  )
  const counts = (['passed', 'skipped', 'neutral'] as const)
    .map((state) => [state, jobs.jobs.filter((job) => job.state === state).length] as const)
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${count} ${STATES[state].label.toLowerCase()}`)
  const listed = jobs.jobs.length + jobs.malformed
  const unread = jobs.total - listed
  return (
    <div className="flex flex-col gap-1">
      <h5 className="type-group-label">
        Jobs of attempt {run.attempt}: {plural(jobs.total, 'job')}
        {counts.length > 0 ? ` · ${counts.join(', ')}` : ''}
      </h5>
      {notPassed.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {notPassed.map((job) => (
            <li key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <StateLabel state={job.state} />
              <span className="min-w-0 flex-1 wrap-anywhere">{job.name}</span>
            </li>
          ))}
        </ul>
      ) : jobs.jobs.length > 0 && run.state === 'failed' ? (
        <p className="type-description">
          No job read failed: the failure may be in jobs not read, or before any job started.
        </p>
      ) : null}
      {unread > 0 ? (
        <p className="type-hint">
          {listed === ACTIONS_JOBS_READ
            ? `Only the first ${ACTIONS_JOBS_READ} were read: ${plural(unread, 'job')} aren’t shown.`
            : `GitHub counts ${plural(jobs.total, 'job')} but listed ${listed}: the rest aren’t shown.`}
        </p>
      ) : null}
      {jobs.malformed > 0 ? (
        <p className="type-hint">
          {plural(jobs.malformed, 'job')} in a form this app doesn’t know left out.
        </p>
      ) : null}
    </div>
  )
}

function RunRow({
  run,
  now,
  evidence
}: {
  run: ActionsRun
  now: number
  /** What ties the run to HEAD, from the default branch's confirmed read only. */
  evidence: { check: boolean; commit: string | null }
}): React.JSX.Element {
  const expanded = useRepositoryActionsStore((state) => state.expanded === run.id)
  const jobs = useRepositoryActionsStore((state) => state.jobs[run.id])
  const toggle = useRepositoryActionsStore((state) => state.toggle)
  const button = useRef<HTMLButtonElement>(null)
  const panel = `run-${run.id}`
  return (
    <li
      className="flex flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return
        // Escape folds the run first; the page's Back comes next.
        event.preventDefault()
        event.stopPropagation()
        void toggle(run)
        button.current?.focus()
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? panel : undefined}
        onClick={() => void toggle(run)}
        className="grid w-full grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1 rounded-component px-3 py-2 text-left hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {expanded ? (
          <ChevronDown className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight className="mt-0.5 size-4 text-muted-foreground" aria-hidden />
        )}
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StateLabel state={run.state} />
            <span className="min-w-0 flex-1 wrap-anywhere">
              {run.workflow}
              <span className="text-muted-foreground"> · {run.title}</span>
            </span>
          </span>
          <span className="type-hint wrap-anywhere">
            {run.event}
            {run.ref === null ? '' : ` · ${run.ref}`} · {run.sha.slice(0, 7)} · #{run.number}
            {run.attempt > 1 ? ` · attempt ${run.attempt}` : ''} · updated{' '}
            {agoText(Date.parse(run.updatedAt), now)}
          </span>
          {evidence.check || evidence.commit !== null ? (
            <span className="type-hint text-link">
              {evidence.check
                ? 'A check on HEAD that didn’t pass belongs to this run.'
                : `Same commit as ${evidence.commit ?? ''} HEAD, as last read.`}
            </span>
          ) : null}
        </span>
      </button>
      {expanded ? (
        <div id={panel} className="flex flex-col gap-2 border-t border-separator px-3 py-2 pl-9">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="type-hint min-w-0 flex-1">
              Attempt {run.attempt}
              {run.attempt > 1 ? ', the latest listed: earlier attempts aren’t listed here.' : '.'}
            </span>
            <Button size="xs" variant="ghost" onClick={() => openLink(run.url)}>
              Open run on GitHub
              <ExternalLink aria-hidden />
            </Button>
          </div>
          <Jobs run={run} jobs={jobs} />
        </div>
      ) : null}
    </li>
  )
}

const ANY = '*'
const named = (name: string): string => `=${name}`

/**
 * The repository's recent workflow runs, read when this part opens and on Refresh only: any
 * branch, tag or event, so a past run says nothing of HEAD now. Nothing here is counted anywhere.
 */
export function ActionsRunsSection({
  row,
  now
}: {
  row: OverviewRow
  now: number
}): React.JSX.Element {
  const owner = actionsOwner(row.account, row.repository)
  // Only this account and repository's listing shows: never another's, even for a moment.
  const view = useRepositoryActionsStore((state) => (state.owner === owner ? state.view : null))
  const loadingMore = useRepositoryActionsStore(
    (state) => state.owner === owner && state.loadingMore
  )
  const moreBusy = useRepositoryActionsStore((state) => state.owner === owner && state.moreBusy)
  // Main reads one thing of a listing at a time: older runs wait for any jobs being read.
  const jobsReading = useRepositoryActionsStore(
    (state) =>
      state.owner === owner && Object.values(state.jobs).some((jobs) => jobs.status === 'reading')
  )
  const filter = useRepositoryActionsStore((state) =>
    state.owner === owner ? state.filter : 'all'
  )
  const workflow = useRepositoryActionsStore((state) =>
    state.owner === owner ? state.workflow : null
  )
  const ref = useRepositoryActionsStore((state) => (state.owner === owner ? state.ref : null))
  const store = useRepositoryActionsStore.getState
  const readable = row.role !== 'contribution' && !row.archived
  const { repository } = row
  const { host, login } = row.account

  // Rows are rebuilt on every read: the listing follows the repository, not the row object.
  useEffect(() => {
    const actions = useRepositoryActionsStore.getState()
    if (readable) void actions.open({ host, login }, repository)
    return () => actions.close()
  }, [readable, host, login, repository])

  // HEAD's evidence only from a read that confirms it: an earlier one may not be HEAD now.
  const branch = row.confirmed ? (row.entry?.health?.branch ?? null) : null
  const headRuns = new Set(branch?.checks.problems.flatMap((check) => check.run ?? []) ?? [])

  const intro = (
    <p className="type-hint">
      Recent workflow runs of any branch, tag or event, newest first, read when this part opens and
      on Refresh. They include earlier commits: a past failure doesn’t say how HEAD stands now (see
      Overview). Logs and artifacts stay on GitHub.
    </p>
  )
  if (!readable)
    return (
      <section aria-label="Actions runs" className="flex flex-col gap-2">
        <h3 className="type-group-label">Actions runs</h3>
        {intro}
        <p className="type-description">
          {row.archived
            ? 'Archived: its runs aren’t read.'
            : 'Runs aren’t read for repositories you only contribute to.'}
        </p>
      </section>
    )

  const runs = view?.status === 'ready' ? view.runs : []
  const workflows = [...new Set(runs.map((run) => run.workflow))].toSorted()
  const refs = [...new Set(runs.flatMap((run) => (run.ref === null ? [] : [run.ref])))].toSorted()
  const shown = runs.filter(
    (run) =>
      IN_FILTER[filter](run.state) &&
      (workflow === null || run.workflow === workflow) &&
      (ref === null || run.ref === ref)
  )
  const narrowed = filter !== 'all' || workflow !== null || ref !== null

  return (
    <section aria-label="Actions runs" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="type-group-label min-w-0 flex-1">Actions runs</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={view?.status === 'reading' || loadingMore}
          onClick={() => void store().open({ host, login }, repository)}
        >
          <RefreshCw aria-hidden />
          Refresh runs
        </Button>
      </div>
      {intro}
      {view === null || view.status === 'reading' ? (
        <p className="type-description flex items-center gap-2">
          <Spinner className="size-4" aria-hidden /> Reading recent runs…
        </p>
      ) : view.status === 'error' ? (
        <Notice tone="error">
          <p>{ERROR}</p>
        </Notice>
      ) : view.status === 'refused' ? (
        <Notice tone="warning">
          <p>{REFUSALS[view.reason]}</p>
        </Notice>
      ) : view.status === 'problem' ? (
        <Notice tone={view.problem === 'changed' ? 'warning' : 'error'}>
          <p>{PROBLEMS[view.problem]}</p>
        </Notice>
      ) : (
        <>
          <p className="type-hint">
            {plural(view.runs.length, 'run')} read of {view.total} GitHub lists, newest first · read{' '}
            {agoText(Date.parse(view.readAt), now)}. Filters narrow only the runs read.
          </p>
          {view.gaps.map((gap) => (
            <Notice key={gap} tone="info">
              <p>{GAPS[gap]}</p>
            </Notice>
          ))}
          {view.total === 0 && view.runs.length === 0 ? (
            <p className="type-description">
              GitHub listed no workflow runs. Actions may be unused, turned off, or its runs
              deleted: this doesn’t say which.
            </p>
          ) : view.runs.length === 0 ? (
            <p className="type-description text-warning">
              GitHub counts {plural(view.total, 'run')}, but none read could be shown (see the notes
              above): this listing is incomplete.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Choice
                  label="Run state"
                  value={filter}
                  options={FILTERS}
                  onChange={(value) => store().setFilter({ filter: value })}
                />
                <Choice
                  label="Workflow"
                  value={workflow === null ? ANY : named(workflow)}
                  options={[
                    { value: ANY, label: 'Any workflow' },
                    ...workflows.map((each) => ({ value: named(each), label: each }))
                  ]}
                  onChange={(value) =>
                    store().setFilter({ workflow: value === ANY ? null : value.slice(1) })
                  }
                />
                <Choice
                  label="Branch or tag"
                  value={ref === null ? ANY : named(ref)}
                  options={[
                    { value: ANY, label: 'Any branch or tag' },
                    ...refs.map((each) => ({ value: named(each), label: each }))
                  ]}
                  onChange={(value) =>
                    store().setFilter({ ref: value === ANY ? null : value.slice(1) })
                  }
                />
                {narrowed ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => store().setFilter({ filter: 'all', workflow: null, ref: null })}
                  >
                    Clear filters
                  </Button>
                ) : null}
              </div>
              {shown.length === 0 ? (
                <p className="type-description">
                  None of the {plural(view.runs.length, 'run')} read match these filters
                  {view.more ? ': older runs may.' : '.'}
                </p>
              ) : (
                <ul aria-label="Recent runs" className="flex flex-col gap-1">
                  {shown.map((run) => (
                    <RunRow
                      key={run.id}
                      run={run}
                      now={now}
                      evidence={{
                        check: headRuns.has(run.id),
                        commit: branch !== null && branch.oid === run.sha ? branch.name : null
                      }}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
          {moreBusy ? (
            <p className="type-description">
              Older runs weren’t read: another read of this repository was under way. Read them
              again once it ends.
            </p>
          ) : null}
          {view.more ? (
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              disabled={loadingMore || jobsReading}
              onClick={() => void store().more()}
            >
              {loadingMore ? <Spinner className="size-3.5" aria-hidden /> : null}
              Read older runs
            </Button>
          ) : null}
        </>
      )}
    </section>
  )
}
