import {
  Archive,
  ArrowDownToLine,
  ChevronsDownUp,
  ChevronsUpDown,
  RefreshCw,
  Undo2
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { HidePanelButton } from '@/components/shell/HidePanelButton'
import { PanelHeaderButton } from '@/components/shell/PanelHeaderButton'
import {
  OpenFolderEmptyState,
  WorkspaceProblemBanner
} from '@/components/workspace/WorkspaceNotices'
import { TrashDialog } from '@/components/files/TrashDialog'
import { type FileTargets, useSourceControlStore } from '@/state/source-control-store'
import { type GitPanelTab, useStashStore } from '@/state/stash-store'
import { cn } from '@/lib/class-names'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useWorktreeStore } from '@/state/worktree-store'
import { ActionFailureNotice } from './ActionFailureNotice'
import type { ChangedFile } from '../../../../shared/source-control-api'
import {
  changeTreeRows,
  checkedFilesByGroup,
  type GitGroup,
  trackedFiles
} from './change-tree-rows'
import { ChangesLoading, ChangesTree } from './ChangesTree'
import { pullPlan, stashPlan } from './commit-plan'
import { CancelGitAction, cancellable, CommitBox } from './CommitBox'
import { RollbackDialog } from './RollbackDialog'
import { AbortOperationDialog } from './AbortOperationDialog'
import { BranchDialogs } from './BranchDialogs'
import { StashDialogs } from './StashDialogs'
import { StashView } from './StashView'
import { ReviewDialogs } from './ReviewDialogs'
import { useRepositoryReviews } from './use-repository-reviews'

const ICON = 'size-4.5'

const TABS: { tab: GitPanelTab; label: string }[] = [
  { tab: 'commit', label: 'Commit' },
  { tab: 'stash', label: 'Stash' }
]

/** Commit and Stash, as the panel's title; the arrow keys move between them. */
function PanelTabs({
  tab,
  onTab
}: {
  tab: GitPanelTab
  onTab: (tab: GitPanelTab) => void
}): React.JSX.Element {
  return (
    <div role="tablist" aria-label="Git" className="flex min-w-0 flex-1 items-center gap-0.5">
      {TABS.map((entry, index) => (
        <button
          key={entry.tab}
          id={`git-panel-tab-${entry.tab}`}
          type="button"
          role="tab"
          aria-selected={entry.tab === tab}
          tabIndex={entry.tab === tab ? 0 : -1}
          onClick={() => onTab(entry.tab)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            const step = event.key === 'ArrowLeft' ? TABS.length - 1 : 1
            const next = TABS[(index + step) % TABS.length]
            if (!next) return
            onTab(next.tab)
            document.getElementById(`git-panel-tab-${next.tab}`)?.focus()
          }}
          className={cn(
            'type-panel-title truncate rounded-component px-2 py-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            entry.tab === tab
              ? 'bg-selection-inactive text-foreground'
              : 'text-muted-foreground hover:bg-hover hover:text-foreground'
          )}
        >
          {entry.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Git side panel: each working tree's changes to check, commit, push, pull or roll back. Nothing
 * is pushed from main: status is read on opening, on window focus, on Refresh and after each action.
 */
export function GitPanel(): React.JSX.Element {
  const workspace = useWorkspaceStore((state) => state.workspace)
  const groups = useSourceControlStore((state) => state.groups)
  const checked = useSourceControlStore((state) => state.checked)
  const toAdd = useSourceControlStore((state) => state.toAdd)
  const openStash = useStashStore((state) => state.openStash)
  const tab = useStashStore((state) => state.tab)
  const showTab = useStashStore((state) => state.showTab)
  const collapsed = useSourceControlStore((state) => state.collapsed)
  const unversionedOpen = useSourceControlStore((state) => state.unversionedOpen)
  const openFolders = useSourceControlStore((state) => state.openFolders)
  const selected = useSourceControlStore((state) => state.selected)
  const running = useSourceControlStore((state) => state.running)
  const failure = useSourceControlStore((state) => state.failure)
  const refresh = useSourceControlStore((state) => state.refresh)
  const pull = useSourceControlStore((state) => state.pull)
  const rollback = useSourceControlStore((state) => state.rollback)
  const expandAll = useSourceControlStore((state) => state.expandAll)
  const collapseAll = useSourceControlStore((state) => state.collapseAll)
  const dismissFailure = useSourceControlStore((state) => state.dismissFailure)
  const abort = useSourceControlStore((state) => state.abort)
  const [rollingBack, setRollingBack] = useState<FileTargets | null>(null)
  const [aborting, setAborting] = useState<GitGroup | null>(null)
  const [trashing, setTrashing] = useState<{ group: GitGroup; files: ChangedFile[] } | null>(null)

  // Opening the panel, folders added or removed, and branches or worktrees git reports read it again.
  useEffect(() => {
    void refresh()
    const unfollowWorkspace = useWorkspaceStore.subscribe((state, previous) => {
      if (state.workspace?.folders !== previous.workspace?.folders) void refresh()
    })
    const unfollowWorktrees = useWorktreeStore.subscribe((state, previous) => {
      if (state.projects !== previous.projects) void refresh()
    })
    return () => {
      unfollowWorkspace()
      unfollowWorktrees()
    }
  }, [refresh])
  useEffect(() => {
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  useRepositoryReviews(groups)

  const rows = useMemo(
    () => changeTreeRows(groups ?? [], collapsed, unversionedOpen, openFolders),
    [groups, collapsed, unversionedOpen, openFolders]
  )
  const checkedTargets = useMemo(
    () => checkedFilesByGroup(groups ?? [], checked, trackedFiles),
    [groups, checked]
  )
  const checkedCount = checkedTargets.reduce((sum, target) => sum + target.files.length, 0)
  const pulling = pullPlan(groups, selected?.root ?? null)
  const stashing = stashPlan(
    groups ?? [],
    checked,
    toAdd,
    selected === null ? null : { root: selected.root, only: false },
    openFolders
  )
  const busy = running !== null
  const problem = workspace?.problem ?? null

  return (
    <>
      <div className="flex h-panel-header shrink-0 items-center gap-1 pt-1 pr-2 pl-2">
        <PanelTabs tab={tab} onTab={showTab} />
        <HidePanelButton view="git" />
      </div>
      {/* Below the tabs, so a narrow panel never squeezes their names. */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 px-2 pb-1">
        <PanelHeaderButton
          label="Refresh"
          busy={running === 'refresh'}
          disabled={busy && running !== 'refresh'}
          onClick={() => void refresh(true)}
        >
          <RefreshCw className={ICON} strokeWidth={1.75} aria-hidden />
        </PanelHeaderButton>
        {tab === 'commit' ? (
          <>
            <PanelHeaderButton
              label="Pull"
              busy={running === 'pull'}
              disabled={pulling.blocked !== null || (busy && running !== 'pull')}
              onClick={() => void pull()}
              tip={pulling.blocked ?? pulling.tip}
            >
              <ArrowDownToLine className={ICON} strokeWidth={1.75} aria-hidden />
            </PanelHeaderButton>
            <PanelHeaderButton
              label="Rollback"
              busy={running === 'rollback'}
              disabled={checkedCount === 0 || (busy && running !== 'rollback')}
              onClick={() => setRollingBack(checkedTargets)}
              tip={checkedCount === 0 ? 'Check the files to roll back' : 'Roll back checked files…'}
            >
              <Undo2 className={ICON} strokeWidth={1.75} aria-hidden />
            </PanelHeaderButton>
            <PanelHeaderButton
              label="Stash Changes"
              busy={running === 'stash'}
              disabled={stashing.target === null || (busy && running !== 'stash')}
              onClick={() => stashing.target && openStash(stashing.target)}
              tip={
                stashing.target === null
                  ? (stashing.blocked ?? 'Check the files to stash')
                  : `Stash the chosen files of ${stashing.target.group.name}…`
              }
            >
              <Archive className={ICON} strokeWidth={1.75} aria-hidden />
            </PanelHeaderButton>
            <PanelHeaderButton label="Expand All" onClick={expandAll}>
              <ChevronsUpDown className={ICON} strokeWidth={1.75} aria-hidden />
            </PanelHeaderButton>
            <PanelHeaderButton label="Collapse All" onClick={collapseAll}>
              <ChevronsDownUp className={ICON} strokeWidth={1.75} aria-hidden />
            </PanelHeaderButton>
          </>
        ) : null}
      </div>
      <div
        role="tabpanel"
        aria-labelledby={`git-panel-tab-${tab}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {problem ? <WorkspaceProblemBanner problem={problem} /> : null}
        {tab === 'stash' ? (
          <>
            <StashView groups={groups} />
            {failure ? <ActionFailureNotice failure={failure} onDismiss={dismissFailure} /> : null}
            {/* Applying or popping a stash runs hooks and can wait on them, as a commit can. */}
            {cancellable(running) ? (
              <div className="flex shrink-0 justify-end p-2">
                <CancelGitAction />
              </div>
            ) : null}
          </>
        ) : (
          <>
            {workspace && workspace.folders.length === 0 && !problem ? (
              <div className="flex-1">
                <OpenFolderEmptyState message="Open a project folder to see its changes and commit them here." />
              </div>
            ) : groups === null ? (
              <div className="flex-1">
                <ChangesLoading />
              </div>
            ) : (
              <ChangesTree
                rows={rows}
                onRollback={setRollingBack}
                onTrash={(group, files) => setTrashing({ group, files })}
                onAbort={setAborting}
              />
            )}
            {failure ? <ActionFailureNotice failure={failure} onDismiss={dismissFailure} /> : null}
            <CommitBox />
          </>
        )}
      </div>
      {rollingBack ? (
        <RollbackDialog
          targets={rollingBack}
          onConfirm={() => void rollback(rollingBack)}
          onClose={() => setRollingBack(null)}
        />
      ) : null}
      {aborting?.operation ? (
        <AbortOperationDialog
          name={aborting.name}
          operation={aborting.operation.kind}
          onConfirm={() => void abort(aborting)}
          onClose={() => setAborting(null)}
        />
      ) : null}
      <BranchDialogs />
      <StashDialogs />
      <ReviewDialogs />
      {trashing ? (
        <TrashDialog
          entries={trashing.files.map((file) => ({
            name: file.path.slice(file.path.lastIndexOf('/') + 1),
            path: file.absolutePath,
            kind: file.nestedRepository || file.folder ? 'directory' : 'file'
          }))}
          onClose={() => setTrashing(null)}
          onTrashed={() => void refresh()}
        />
      ) : null}
    </>
  )
}
