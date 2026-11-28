import type { WorkspaceView } from '../../shared/workspace-api'

/**
 * The folders whose sessions Recent lists: each project folder that exists. Linked worktrees
 * aren't read; a session run in one is listed once that worktree is opened as a project.
 */
export function catalogScopes(folders: WorkspaceView['folders']): string[] {
  return folders
    .filter((folder) => !folder.missing && folder.kind === 'project')
    .map((folder) => folder.path)
}
