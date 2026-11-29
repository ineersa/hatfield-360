import { type FSWatcher, watch } from 'chokidar'
import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isDependencyFolder } from '../../shared/dependency-folders'
import { ignoredNames, ignoredPaths } from '../git/git-ignore'
import { worktreeStore } from '../git/worktree-store'
import { isPathInside } from './path-containment'

/**
 * The working trees inside `root` that the worktree store follows (a multi-repo project's
 * repositories and their linked worktrees), as real paths: each brings its own ignore rules.
 */
async function workingTreesInside(root: string): Promise<string[]> {
  const folders = worktreeStore
    .view()
    .flatMap((project) => project.repositories ?? [])
    .flatMap((repository) =>
      repository.status === 'git'
        ? repository.worktrees.filter((tree) => !tree.prunable).map((tree) => tree.path)
        : [repository.folder]
    )
  const real = await Promise.all(folders.map((folder) => realpath(folder).catch(() => null)))
  return [...new Set(real)]
    .filter(
      (folder): folder is string => folder !== null && folder !== root && isPathInside(folder, root)
    )
    .toSorted((a, b) => a.localeCompare(b))
}

/** Writes come in bursts (a save, a checkout, an install); they are reported together. */
const BATCH_DELAY_MS = 100

export type ProjectChange = {
  path: string
  kind: 'add' | 'change' | 'unlink'
  folder: boolean
}

type Listener = (changes: ProjectChange[]) => void

/** Where the folders the user excluded come from: the workspace, which main hands in at startup. */
export type ExcludedFolders = {
  paths: () => Promise<string[]>
  /** Returns a function that stops listening. */
  onChange: (listener: () => void) => () => void
}

let excludedFolders: ExcludedFolders = { paths: async () => [], onChange: () => () => {} }

/** Leaves the folders `source` names out of every project watcher from now on. */
export function followExcludedFolders(source: ExcludedFolders): void {
  excludedFolders = source
}

/** The folders the user excluded inside `root`. */
// Strictly inside: a workspace folder excluded from an outer one is still watched as its own root.
const excludedInside = async (root: string): Promise<Set<string>> =>
  new Set(
    (await excludedFolders.paths()).filter((path) => path !== root && isPathInside(path, root))
  )

/**
 * One workspace folder watched with chokidar, all of it but what git ignores, what the user
 * excluded, `.git` itself and dependency folders (`node_modules`, a virtualenv), which git may
 * not ignore or not manage at all. The ignored set is git's answer, asked again when a
 * `.gitignore` changes; a folder that appears later is checked with git when it arrives.
 */
class ProjectWatch {
  readonly listeners = new Set<Listener>()
  /** Listeners that hear changes without keeping the watcher open (open files). */
  readonly followers = new Set<Listener>()
  /** Watching, with git's ignored set known, so `covers` answers right. */
  started = false
  readonly ready: Promise<boolean>
  private ignored = new Set<string>()
  private excluded = new Set<string>()
  private watcher: FSWatcher | null = null
  private pending: ProjectChange[] = []
  private timer: NodeJS.Timeout | null = null
  private closed = false
  private failed = false
  /** The multi-repo project's working trees whose ignore rules apply here. */
  private workingTrees: string[] = []
  private readonly unfollowWorkingTrees: () => void
  private readonly unfollowExclusions: () => void

  constructor(
    readonly root: string,
    private readonly fail: (message: string) => void
  ) {
    this.ready = this.start()
    this.unfollowWorkingTrees = worktreeStore.onChange(() => void this.workingTreesChanged())
    this.unfollowExclusions = excludedFolders.onChange(() => void this.refreshExcluded())
  }

  /** Whether changes to `path` are heard here: inside the folder and not ignored. */
  covers(path: string): boolean {
    return isPathInside(path, this.root) && !this.isIgnored(path)
  }

  close(): void {
    this.closed = true
    this.started = false
    this.unfollowWorkingTrees()
    this.unfollowExclusions()
    if (this.timer) clearTimeout(this.timer)
    void this.watcher?.close()
    projectsChanged()
  }

  private async start(): Promise<boolean> {
    this.workingTrees = await workingTreesInside(this.root)
    this.ignored = new Set(await ignoredPaths(this.root, this.workingTrees))
    this.excluded = await excludedInside(this.root)
    if (this.closed) return false
    const watcher = watch(this.root, {
      ignoreInitial: true,
      atomic: true,
      ignored: (path: string) => this.isIgnored(path)
    })
    this.watcher = watcher
    watcher.on('add', (path) => this.changed({ path, kind: 'add', folder: false }))
    watcher.on('addDir', (path) => this.changed({ path, kind: 'add', folder: true }))
    watcher.on('change', (path) => this.changed({ path, kind: 'change', folder: false }))
    watcher.on('unlink', (path) => this.changed({ path, kind: 'unlink', folder: false }))
    watcher.on('unlinkDir', (path) => this.changed({ path, kind: 'unlink', folder: true }))
    watcher.on('error', (error) => this.report(error))
    const ready = await new Promise<boolean>((resolve) => {
      watcher.once('ready', () => resolve(true))
      watcher.once('error', () => resolve(false))
    })
    if (ready && !this.closed) {
      this.started = true
      projectsChanged()
    }
    return ready
  }

  private isIgnored(path: string): boolean {
    for (let each = path; isPathInside(each, this.root); each = dirname(each)) {
      const name = basename(each)
      if (
        name === '.git' ||
        isDependencyFolder(name) ||
        this.ignored.has(each) ||
        this.excluded.has(each)
      )
        return true
      if (each === this.root) break
    }
    return false
  }

  private changed(change: ProjectChange): void {
    if (basename(change.path) === '.gitignore') void this.refreshIgnored()
    else if (change.kind === 'add' && change.folder) void this.checkIgnored(change.path)
    this.pending.push(change)
    this.timer ??= setTimeout(() => {
      this.timer = null
      const changes = this.pending.filter((each) => !this.isIgnored(each.path))
      this.pending = []
      if (changes.length === 0) return
      for (const listener of [...this.listeners, ...this.followers]) listener(changes)
    }, BATCH_DELAY_MS)
  }

  /** A new folder git ignores (a fresh `node_modules`) stops being watched. */
  private async checkIgnored(folder: string): Promise<void> {
    const ignored = await ignoredNames(dirname(folder), [basename(folder)])
    if (this.closed || !ignored.has(basename(folder))) return
    this.ignored.add(folder)
    this.watcher?.unwatch(folder)
    projectsChanged()
  }

  /** A repository or worktree added to, or removed from, a multi-repo project brings its own ignore rules. */
  private async workingTreesChanged(): Promise<void> {
    const now = await workingTreesInside(this.root)
    if (this.closed || JSON.stringify(now) === JSON.stringify(this.workingTrees)) return
    this.workingTrees = now
    await this.refreshIgnored()
  }

  private async refreshIgnored(): Promise<void> {
    const now = new Set(await ignoredPaths(this.root, this.workingTrees))
    if (this.closed) return
    const before = this.ignored
    this.ignored = now
    for (const path of before) if (!now.has(path)) this.watcher?.add(path)
    for (const path of now) if (!before.has(path)) this.watcher?.unwatch(path)
    projectsChanged()
  }

  /** A folder the user excluded stops being watched; one whose exclusion is cancelled is watched again. */
  private async refreshExcluded(): Promise<void> {
    const now = await excludedInside(this.root)
    if (this.closed) return
    const before = this.excluded
    this.excluded = now
    for (const path of before) if (!now.has(path) && !this.isIgnored(path)) this.watcher?.add(path)
    for (const path of now) if (!before.has(path)) this.watcher?.unwatch(path)
    if (before.size !== now.size || [...now].some((path) => !before.has(path))) projectsChanged()
  }

  private report(error: unknown): void {
    if (this.failed || this.closed) return
    this.failed = true
    const reason = error instanceof Error ? error.message : String(error)
    this.fail(`Changes on disk under ${this.root} may be missed: ${reason}`)
  }
}

const projects = new Map<string, ProjectWatch>()
const observers = new Set<() => void>()

function projectsChanged(): void {
  for (const observer of observers) observer()
}

/**
 * Calls `observer` whenever what project watchers cover may have changed: one started or closed,
 * or git's ignored set changed. Returns a function that stops it.
 */
export function observeProjects(observer: () => void): () => void {
  observers.add(observer)
  return () => observers.delete(observer)
}

export type FollowedProject = {
  root: string
  covers: (path: string) => boolean
  /** Hears the watcher's changes without keeping it open; returns a function that stops. */
  follow: (listener: Listener) => () => void
}

/** The started project watcher that hears of `path`, if one is open (no new one is made). */
export function projectCovering(path: string): FollowedProject | null {
  for (const project of projects.values()) {
    if (!project.started || !project.covers(path)) continue
    return {
      root: project.root,
      covers: (each) => project.started && project.covers(each),
      follow: (listener) => {
        project.followers.add(listener)
        return () => project.followers.delete(listener)
      }
    }
  }
  return null
}

export type ProjectSubscription = {
  /** Resolves once changes are heard, false when the folder couldn't be watched. */
  ready: Promise<boolean>
  covers: (path: string) => boolean
  stop: () => void
}

/**
 * Hears of changes in the workspace folder `root` (a real path). Every listener on the same folder
 * shares one watcher, which closes with its last listener.
 */
export function watchProject(root: string, listener: Listener): ProjectSubscription {
  let project = projects.get(root)
  if (!project) {
    project = new ProjectWatch(root, (message) => console.warn(message))
    projects.set(root, project)
  }
  const watched = project
  watched.listeners.add(listener)
  return {
    ready: watched.ready,
    covers: (path) => watched.covers(path),
    stop: () => {
      watched.listeners.delete(listener)
      if (watched.listeners.size > 0 || projects.get(root) !== watched) return
      watched.close()
      projects.delete(root)
    }
  }
}
