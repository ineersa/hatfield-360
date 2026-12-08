import type { ProjectWorktrees, RepositoryWorktrees, Worktree } from './worktree-api'

/** A project's repositories: the folder's own when it is one, then those inside a multi-repo folder. */
export function projectRepositories(project: ProjectWorktrees | undefined): RepositoryWorktrees[] {
  if (!project) return []
  const repositories = project.repositories ?? []
  if (project.status === 'not-git') return repositories
  const own: RepositoryWorktrees =
    project.status === 'git'
      ? { folder: project.folder, status: 'git', worktrees: project.worktrees }
      : { folder: project.folder, status: 'error', message: project.message }
  return [own, ...repositories]
}

/** A linked worktree with the repository it belongs to. */
export type LinkedWorktree = Worktree & { repository: string }

/** The linked worktrees (`git worktree add`) of every repository of a project. */
export function linkedWorktrees(project: ProjectWorktrees | undefined): LinkedWorktree[] {
  return projectRepositories(project).flatMap((repository) =>
    repository.status === 'git'
      ? repository.worktrees
          .filter((tree) => !tree.project)
          .map((tree) => ({ ...tree, repository: repository.folder }))
      : []
  )
}

/** Every working tree of every repository of a project: each one's own checkout and its linked worktrees. */
function workingTrees(project: ProjectWorktrees | undefined): Worktree[] {
  return projectRepositories(project).flatMap((repository) =>
    repository.status === 'git' ? repository.worktrees : []
  )
}

/**
 * The folders an agent of the project may run in: each repository's folder as the workspace names
 * it (git resolves symlinks in the paths it lists) and every working tree that still exists.
 */
export function agentFolders(project: ProjectWorktrees | undefined): string[] {
  return [
    ...projectRepositories(project).map((repository) => repository.folder),
    ...workingTrees(project)
      .filter((tree) => !tree.prunable)
      .map((tree) => tree.path)
  ]
}

const within = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`)

/** The repository inside a multi-repo project whose folder or linked worktree holds `path`; null for any other path. */
export function innerRepositoryOf(
  project: ProjectWorktrees | undefined,
  path: string
): string | null {
  for (const repository of project?.repositories ?? []) {
    const trees = repository.status === 'git' ? repository.worktrees.map((tree) => tree.path) : []
    if ([repository.folder, ...trees].some((folder) => within(path, folder)))
      return repository.folder
  }
  return null
}

/** The working tree of any of the project's repositories that holds `path`: the innermost, as repositories nest. */
function worktreeOf(project: ProjectWorktrees | undefined, path: string): Worktree | null {
  let found: Worktree | null = null
  for (const repository of projectRepositories(project)) {
    if (repository.status !== 'git') continue
    for (const tree of repository.worktrees) {
      if (within(path, tree.path) && tree.path.length > (found?.path.length ?? -1)) found = tree
    }
  }
  return found
}

/**
 * The working tree a session of the project runs in. Main places a session by resolved path, so its
 * worktree is trusted first; a cwd reached through a symlink matches no tree by path, and is then
 * taken to be the project's own checkout.
 */
export function sessionWorktree(
  project: ProjectWorktrees | undefined,
  session: { cwd: string; worktree: string | null }
): Worktree | null {
  const trees = workingTrees(project)
  return (
    trees.find((tree) => tree.path === session.worktree) ??
    worktreeOf(project, session.cwd) ??
    (session.worktree === null ? (trees.find((tree) => tree.project) ?? null) : null)
  )
}
