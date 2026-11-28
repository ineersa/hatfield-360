import type { WorkspaceView } from '../../shared/workspace-api'
import type { ProjectWorktrees } from '../../shared/worktree-api'

/**
 * The folders whose sessions Recent lists, each with the project it belongs to: every project
 * folder that exists, and the repositories inside a multi-repo one. Linked worktrees aren't read;
 * a session run in one is listed once that worktree is opened as a project.
 */
export function catalogScopes(
  folders: WorkspaceView['folders'],
  projects: ProjectWorktrees[]
): Map<string, string> {
  const scopes = new Map<string, string>()
  for (const folder of folders) {
    if (folder.missing || folder.kind !== 'project') continue
    scopes.set(folder.path, folder.path)
    const project = projects.find((entry) => entry.folder === folder.path)
    for (const repository of project?.repositories ?? []) {
      if (!scopes.has(repository.folder)) scopes.set(repository.folder, folder.path)
    }
  }
  return scopes
}
