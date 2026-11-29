import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceFolder } from '../../shared/workspace-api'
import { linkedWorktrees } from '../../shared/project-repositories'
import type { ProjectWorktrees } from '../../shared/worktree-api'
import { worktreeStore } from '../git/worktree-store'
import { workspaceStore } from '../workspace/workspace-store'
import { isPathInside } from './path-containment'

/** A folder main may read inside: a workspace folder or a project's linked worktree. */
export type FileRoot = {
  path: string
  /** Projects and worktrees get git's ignore status; plain folders don't. */
  git: boolean
  /** Folders inside it the user excluded, as absolute paths through `path`. */
  excluded: string[]
}

type ChangeListener = () => void

function rootsOf(folders: WorkspaceFolder[], projects: ProjectWorktrees[]): FileRoot[] {
  const present = folders.filter((folder) => !folder.missing)
  const projectPaths = new Set(
    present.filter((folder) => folder.kind === 'project').map((folder) => folder.path)
  )
  const worktrees = projects.flatMap((project) =>
    projectPaths.has(project.folder)
      ? linkedWorktrees(project)
          .filter((worktree) => !worktree.prunable)
          .map((worktree) => ({ path: worktree.path, git: true, excluded: [] }))
      : []
  )
  return [
    ...present.map((folder) => ({
      path: folder.path,
      git: folder.kind === 'project',
      excluded: folder.excluded.map((each) => join(folder.path, each))
    })),
    ...worktrees
  ]
}

/** The roots of the open workspace, following its folders and their worktrees as they change. */
class FileRoots {
  private folders: WorkspaceFolder[] = []
  private projects: ProjectWorktrees[] = []
  private loaded: Promise<void> | null = null
  private readonly listeners = new Set<ChangeListener>()

  /** Returns a function that stops listening. */
  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async current(): Promise<FileRoot[]> {
    this.loaded ??= this.start()
    await this.loaded
    return rootsOf(this.folders, this.projects)
  }

  /** Every excluded folder, through its workspace folder's path and through where that really is. */
  async excludedPaths(): Promise<string[]> {
    const roots = await this.current()
    const paths = await Promise.all(
      roots.map(async (root) => {
        const real = await realpath(root.path).catch(() => root.path)
        return root.excluded.flatMap((each) => [each, join(real, each.slice(root.path.length))])
      })
    )
    return [...new Set(paths.flat())]
  }

  /** The excluded folders strictly inside `root`: a workspace folder excluded from an outer one keeps itself. */
  async excludedIn(root: string): Promise<string[]> {
    const real = await realpath(root).catch(() => root)
    return (await this.excludedPaths()).filter((path) =>
      [root, real].some((each) => path !== each && isPathInside(path, each))
    )
  }

  private async start(): Promise<void> {
    workspaceStore.onChange((view) => {
      this.folders = view.folders
      this.emit()
    })
    worktreeStore.onChange((projects) => {
      this.projects = projects
      this.emit()
    })
    this.folders = (await workspaceStore.view()).folders
    this.projects = worktreeStore.view()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

export const fileRoots = new FileRoots()
