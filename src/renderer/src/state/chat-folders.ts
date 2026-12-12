import { separatorOf } from '../components/editor/editor-tab-labels'
import { treeRoots } from '../components/files/file-tree-rows'
import type { WorkspaceFolder } from '../../../shared/workspace-api'
import type { ProjectWorktrees } from '../../../shared/worktree-api'

/** A folder a chat can run in: a workspace folder that is there, or a linked worktree of a project. */
export type ChatFolder = { path: string; name: string }

/** The folders main lets a chat start in (its file roots), in the order the Files tree lists them. */
export function chatFolders(
  folders: WorkspaceFolder[],
  projects: Record<string, ProjectWorktrees>
): ChatFolder[] {
  return treeRoots(folders, projects)
    .filter((root) => !root.folder.missing)
    .flatMap((root) => [
      { path: root.path, name: root.name },
      ...[...root.worktrees, ...Object.values(root.nested).flat()].map((tree) => ({
        path: tree.path,
        name: `${tree.name} (${tree.branch})`
      }))
    ])
}

/** The choice holding `path`: the innermost, since a worktree can sit inside its project. */
export function chatFolderHolding(path: string, choices: ChatFolder[]): string | null {
  const holding = choices.filter(
    (choice) => path === choice.path || path.startsWith(choice.path + separatorOf(choice.path))
  )
  return holding.toSorted((a, b) => b.path.length - a.path.length)[0]?.path ?? null
}
