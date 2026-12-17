import {
  FolderTree,
  GitCommitHorizontal,
  GitPullRequest,
  Search,
  SquareKanban,
  TerminalSquare,
  type LucideIcon
} from 'lucide-react'
import type { ComponentType } from 'react'
import { FilesPanel } from '@/components/files/FilesPanel'
import { GitHubMain } from '@/components/github/GitHubMain'
import { GitHubPanel } from '@/components/github/GitHubPanel'
import { GitMainEmpty } from '@/components/git/GitMainEmpty'
import { GitPanel } from '@/components/git/GitPanel'
import { SearchPanel } from '@/components/search/SearchPanel'
import { TaskBoard } from '@/components/tasks/TaskBoard'
import { TasksPanel } from '@/components/tasks/TasksPanel'
import { TerminalEmptyState } from '@/components/terminal/TerminalEmptyState'
import { WorkspacePanel } from '@/components/workspace/WorkspacePanel'
import type { ShellViewId } from '../../../../shared/shell-layout-api'

export type ShellView = {
  id: ShellViewId
  label: string
  description: string
  Icon: LucideIcon
  mainPlaceholder: string
  /** Replaces the placeholder text when the view has something to start with. */
  MainEmpty?: ComponentType
  /** Fills the main area whenever the view shows, with or without workspace folders. */
  Main?: ComponentType
  Panel: ComponentType
  /**
   * The main area width this view needs. Beside the open side panel it keeps that much, the panel
   * narrowing; where even the narrowest panel would leave less, the panel shows over the main area
   * instead, still capped to leave a dimmed strip to click away. Its saved width is never changed
   * by this and shows again once there is room. Without it the main area keeps only a sliver.
   */
  panelOverlayBelow?: number
}

export const SHELL_VIEWS: readonly ShellView[] = [
  {
    id: 'agents',
    label: 'Agents',
    description: 'Workspace, worktrees and agent sessions',
    Icon: TerminalSquare,
    Panel: WorkspacePanel,
    MainEmpty: TerminalEmptyState,
    mainPlaceholder: 'Terminals with tabs and split panes open here.'
  },
  {
    id: 'files',
    label: 'Files',
    description: 'Project file tree and editor',
    Icon: FolderTree,
    Panel: FilesPanel,
    mainPlaceholder:
      'Double-click a file in the tree to open it here, or press Shift twice to search everywhere.'
  },
  {
    id: 'search',
    label: 'Find in Files',
    description: 'Search text across the workspace',
    Icon: Search,
    Panel: SearchPanel,
    mainPlaceholder: 'Search results open here in editor tabs.'
  },
  {
    id: 'git',
    label: 'Git',
    description: 'Changes, commit, and review in hunk',
    Icon: GitCommitHorizontal,
    Panel: GitPanel,
    MainEmpty: GitMainEmpty,
    mainPlaceholder: 'hunk Review and Log tabs open here.'
  },
  {
    id: 'tasks',
    label: 'Tasks',
    description:
      'Workflow tasks of the workspace’s projects and the projects added to Tasks, read-only',
    Icon: SquareKanban,
    Panel: TasksPanel,
    // Added projects' tasks show with no workspace folders too.
    Main: TaskBoard,
    mainPlaceholder: 'The workspace’s tasks show here by stage.'
  },
  {
    id: 'github',
    label: 'GitHub',
    description: 'Your open pull requests, incoming issues, and your repositories’ health',
    Icon: GitPullRequest,
    Panel: GitHubPanel,
    Main: GitHubMain,
    // The queue's rows and filters need about this much room to be usable.
    panelOverlayBelow: 360,
    mainPlaceholder: ''
  }
]
