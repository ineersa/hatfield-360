import type { PaneLeaf, PaneLayout, TerminalLayout } from '../../shared/terminal-workspace-api'
import { pinKey } from '../../shared/pinned-session'
import { createHash } from 'node:crypto'
import { readdir, realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { isPathInside } from '../files/path-containment'
import { acquireDefaultWorkspaceLock, type DefaultWorkspaceLock } from './default-workspace-lock'
import { excludedFolderPath } from './excluded-folders'
import { createGeneratedWorkspaceFile } from './workspace-name'
import type { Notice } from '../../shared/notice'
import { isRepositoryRoot } from '../git/git-repository'
import type {
  RecentEntry,
  RecentTarget,
  WorkspaceFolder,
  WorkspaceFolderKind,
  WorkspaceView
} from '../../shared/workspace-api'
import {
  type AppState,
  readAppState,
  type RecentItem,
  withRecent,
  writeAppState
} from './app-state'
import {
  readWorkspaceFile,
  type WorkspaceContents,
  type WorkspaceEntry,
  WORKSPACE_FILE_EXTENSION,
  withWorkspaceExtension,
  writeWorkspaceFile,
  writeWorkspaceFileKeepingOptions,
  copyInstructionsFile,
  defaultInstructionsFile
} from './workspace-file'

type ChangeListener = (view: WorkspaceView) => void
type SaveWorkspaceMode = 'save-as' | 'duplicate'
type PreviousGeneratedCleanup = 'auto' | 'always' | 'never'

type OpenWorkspace = {
  file: string
  isDefault: boolean
  /** Created automatically on launch (`--new-workspace` or default-workspace lock fallback). */
  generated?: true
  /** By absolute path, in the user's order. */
  folders: WorkspaceEntry[]
  problem: string | null
  terminals?: TerminalLayout
  instructions?: string
  languageServers?: Record<string, unknown>
}

type Session = { workspace: OpenWorkspace; state: AppState }

const DEFAULT_WORKSPACE_NAME = 'Default Workspace'

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    return await realpath(absolute)
  } catch {
    const parent = dirname(absolute)
    if (parent === absolute) return absolute
    return join(await canonicalPath(parent), basename(absolute))
  }
}

async function isSameExistingFile(a: string, b: string): Promise<boolean> {
  try {
    const [statA, statB] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })])
    return statA.dev === statB.dev && statA.ino === statB.ino
  } catch {
    return false
  }
}

async function isSamePath(a: string, b: string): Promise<boolean> {
  if (resolve(a) === resolve(b)) return true
  if (await isSameExistingFile(a, b)) return true
  const [canonA, canonB] = await Promise.all([canonicalPath(a), canonicalPath(b)])
  return canonA === canonB
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code

function workspaceFileName(file: string): string {
  return basename(file, WORKSPACE_FILE_EXTENSION)
}

const folderName = (path: string): string => basename(path) || path

/** The default workspace is app-owned: an unreadable file is moved aside and the workspace starts empty. */
async function loadDefaultWorkspace(file: string): Promise<OpenWorkspace> {
  const read = await readWorkspaceFile(file)
  const workspace: OpenWorkspace = { file, isDefault: true, folders: [], problem: null }
  if (read.status === 'ok')
    return {
      ...workspace,
      folders: read.folders,
      ...(read.terminals ? { terminals: read.terminals } : {}),
      ...(read.instructions === undefined ? {} : { instructions: read.instructions }),
      ...(read.languageServers === undefined ? {} : { languageServers: read.languageServers })
    }
  if (read.status === 'newer') {
    // Leave the file untouched so the newer app version can still read it.
    return {
      ...workspace,
      problem: `This workspace was saved by a newer version of Hatfield 360 (format ${read.version}). Update the app to change it.`
    }
  }
  if (read.status === 'corrupt') {
    // Keep the unreadable file for the user to inspect.
    await rename(file, `${file}.corrupt-${Date.now()}`)
    console.warn(`Workspace file ${file} was unreadable (${read.reason}); moved it aside.`)
  }
  return workspace
}

/** Workspace files belong to the user: anything unusable is refused with a reason and never touched. */
async function loadWorkspaceFile(file: string): Promise<OpenWorkspace> {
  const read = await readWorkspaceFile(file)
  if (read.status === 'ok') {
    return {
      file,
      isDefault: false,
      folders: read.folders,
      ...(read.terminals ? { terminals: read.terminals } : {}),
      ...(read.instructions === undefined ? {} : { instructions: read.instructions }),
      ...(read.languageServers === undefined ? {} : { languageServers: read.languageServers }),
      problem: null
    }
  }
  const reason =
    read.status === 'missing'
      ? 'the file does not exist'
      : read.status === 'newer'
        ? `it was saved by a newer version of Hatfield 360 (format ${read.version})`
        : `the file is broken (${read.reason})`
  throw new Error(`Can't open workspace "${workspaceFileName(file)}": ${reason}.`)
}

type NamedLock = { key: string; file: string; lock: DefaultWorkspaceLock }

/** The workspace open in the window, the Recent list, and change notifications. */
export class WorkspaceStore {
  private terminalGeneration = 0
  private terminalsFrozen = false
  private session: Promise<Session> | null = null
  private defaultLock: DefaultWorkspaceLock | null = null
  /** The lock on the named workspace open in this window, so no other window opens it too. */
  private namedLock: NamedLock | null = null
  private notice: Notice | null = null
  private noticeCount = 0
  /** Serializes changes so concurrent actions can't interleave their writes. */
  private queue: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<ChangeListener>()

  constructor(
    private readonly dataDir: () => string,
    private readonly startWithNewWorkspace: () => boolean = () => false
  ) {}

  onChange(listener: ChangeListener): void {
    this.listeners.add(listener)
  }

  async view(): Promise<WorkspaceView> {
    const { workspace, state } = await this.ready()
    const terminalGeneration = this.terminalGeneration
    const folders: WorkspaceFolder[] = await Promise.all(
      workspace.folders.map(async ({ path, kind, multiRepo, excluded }) => ({
        path,
        name: folderName(path),
        kind,
        multiRepo: multiRepo === true,
        missing: !(await isDirectory(path)),
        excluded: excluded ?? []
      }))
    )
    const recentWorkspaces = state.recent.filter((item) => item.kind === 'workspace')
    const unlisted = (await this.storedWorkspaceFiles())
      .filter((path) => !recentWorkspaces.some((item) => item.path === path))
      .map((path): RecentItem => ({ kind: 'workspace', path }))
    const ordered = [
      ...recentWorkspaces,
      ...unlisted,
      ...state.recent.filter((item) => item.kind === 'folder')
    ]
    const recent: RecentEntry[] = [
      {
        kind: 'default',
        path: this.defaultFile(),
        name: DEFAULT_WORKSPACE_NAME,
        missing: false,
        current: workspace.isDefault,
        stored: true
      },
      ...(await Promise.all(
        ordered.map(async (item) =>
          item.kind === 'workspace'
            ? {
                ...item,
                name: workspaceFileName(item.path),
                missing: !(await isFile(item.path)),
                current: !workspace.isDefault && item.path === workspace.file,
                stored: this.isStored(item.path)
              }
            : {
                ...item,
                name: folderName(item.path),
                missing: !(await isDirectory(item.path)),
                current: false,
                stored: false
              }
        )
      ))
    ]
    return {
      name: workspace.isDefault ? DEFAULT_WORKSPACE_NAME : workspaceFileName(workspace.file),
      file: workspace.isDefault ? null : workspace.file,
      folders,
      terminalGeneration,
      ...(workspace.terminals ? { terminals: workspace.terminals } : {}),
      problem: workspace.problem,
      notice: this.notice,
      recent
    }
  }

  /**
   * Adds a folder to the open workspace and to Recent, as a project when it is a git repository; a
   * folder already there as a plain folder becomes a project. Returns false when nothing changed.
   */
  addFolder(path: string): Promise<boolean> {
    return this.change((session) => this.addFolderTo(session, resolve(path)))
  }

  removeFolder(path: string): Promise<boolean> {
    return this.change(async ({ workspace }) => {
      if (workspace.problem) throw new Error(workspace.problem)
      const folders = workspace.folders.filter((folder) => folder.path !== path)
      if (folders.length === workspace.folders.length) return false
      await this.saveOpen(workspace, { ...workspace, folders })
      workspace.folders = folders
      return true
    })
  }

  /** Moves a folder into or out of Projects; returns false when it isn't in the workspace. */
  setFolderKind(path: string, kind: WorkspaceFolderKind): Promise<boolean> {
    return this.change(async ({ workspace }) => {
      if (workspace.problem) throw new Error(workspace.problem)
      if (!workspace.folders.some((folder) => folder.path === path)) return false
      // A folder hidden from Projects stops being a multi-repo folder too.
      const folders = workspace.folders.map((folder): WorkspaceEntry => {
        if (folder.path !== path) return folder
        if (kind === 'project') return { ...folder, kind }
        const { multiRepo: _dropped, ...rest } = folder
        return { ...rest, kind }
      })
      await this.saveOpen(workspace, { ...workspace, folders })
      workspace.folders = folders
      return true
    })
  }

  /** Marks a folder as holding repositories (making it a project) or unmarks it; false when it isn't in the workspace. */
  setFolderMultiRepo(path: string, multiRepo: boolean): Promise<boolean> {
    return this.change(async ({ workspace }) => {
      if (workspace.problem) throw new Error(workspace.problem)
      if (!workspace.folders.some((folder) => folder.path === path)) return false
      const folders = workspace.folders.map((folder): WorkspaceEntry => {
        if (folder.path !== path) return folder
        if (multiRepo) return { ...folder, kind: 'project', multiRepo: true }
        const { multiRepo: _dropped, ...rest } = folder
        return rest
      })
      await this.saveOpen(workspace, { ...workspace, folders })
      workspace.folders = folders
      return true
    })
  }

  /** Excludes a folder inside a workspace folder, or cancels that; false when nothing changed. */
  setDirectoryExcluded(path: string, excluded: boolean): Promise<boolean> {
    return this.change(async ({ workspace }) => {
      if (workspace.problem) throw new Error(workspace.problem)
      const target = resolve(path)
      // Excluded from an outer folder, a workspace folder of its own would be left out entirely.
      if (workspace.folders.some((folder) => folder.path === target))
        throw new Error(`A workspace folder can't be excluded: ${path}`)
      const owner = workspace.folders
        .filter((folder) => target !== folder.path && isPathInside(target, folder.path))
        .toSorted((a, b) => b.path.length - a.path.length)[0]
      const stored =
        owner === undefined
          ? null
          : excludedFolderPath(relative(owner.path, target).split(sep).join('/'))
      if (owner === undefined || stored === null)
        throw new Error(`Only a folder inside a workspace folder can be excluded: ${path}`)
      const current = owner.excluded ?? []
      let next: string[]
      if (excluded) {
        if (!(await isDirectory(target))) throw new Error(`Not a folder: ${path}`)
        if (current.some((each) => stored === each || stored.startsWith(`${each}/`))) return false
        // Exclusions inside the new one say nothing more.
        next = [...current.filter((each) => !each.startsWith(`${stored}/`)), stored].toSorted()
      } else {
        next = current.filter((each) => each !== stored)
        if (next.length === current.length) return false
      }
      const folders = workspace.folders.map((folder): WorkspaceEntry => {
        if (folder !== owner) return folder
        const { excluded: _old, ...rest } = folder
        return next.length > 0 ? { ...rest, excluded: next } : rest
      })
      await this.saveOpen(workspace, { ...workspace, folders })
      workspace.folders = folders
      return true
    })
  }

  openWorkspaceFile(file: string): Promise<void> {
    return this.change(async (session) => {
      const resolved = resolve(file)
      if (await isSamePath(resolved, this.defaultFile())) {
        await this.openDefault(session)
        return
      }
      const workspace = await loadWorkspaceFile(resolved)
      await this.withNamedLock(workspace.file, () =>
        this.switchTo(session, workspace, remembered(session.state, workspace.file))
      )
    })
  }

  /**
   * Writes the open workspace's folders to a new file and switches to it. For a workspace
   * generated in this session, Save As renames it (removing the generated file and its Recent
   * entry); Duplicate and non-generated workspaces leave the old file untouched.
   */
  saveWorkspaceAs(file: string, mode: SaveWorkspaceMode = 'save-as'): Promise<void> {
    return this.change(async (session) => {
      const { workspace } = session
      if (workspace.problem) throw new Error(workspace.problem)
      const target = withWorkspaceExtension(file)
      if (await isSamePath(target, this.defaultFile())) {
        throw new Error('Choose another place for the workspace.')
      }
      const sameDestination = await isSamePath(target, workspace.file)
      const renameGenerated = mode === 'save-as' && workspace.generated === true && !sameDestination
      const sourceInstructions = workspace.instructions ?? defaultInstructionsFile(workspace.file)
      const targetInstructions = defaultInstructionsFile(target)
      let copiedInstructions = false
      // Locked before it is written: a workspace another window has open is never overwritten.
      await this.withNamedLock(target, async () => {
        // The copy starts with the map's contents in a file of its own, beside the new workspace file.
        copiedInstructions = await copyInstructionsFile(sourceInstructions, targetInstructions)
        await this.readLanguageServers(workspace)
        const { instructions: _source, generated: _generated, ...copy } = workspace
        await writeWorkspaceFile(target, copy)
        await this.switchTo(
          session,
          { ...copy, file: target, isDefault: false },
          remembered(session.state, target),
          true,
          renameGenerated ? 'always' : mode === 'duplicate' ? 'never' : 'auto'
        )
      })
      if (
        renameGenerated &&
        copiedInstructions &&
        workspace.instructions === undefined &&
        !(await isSamePath(sourceInstructions, targetInstructions))
      ) {
        await unlink(sourceInstructions).catch((error: unknown) => {
          if (!hasCode(error, 'ENOENT')) {
            console.error('Removing old generated workspace map failed:', error)
          }
        })
      }
    })
  }

  /** Returns to the default workspace. */
  closeWorkspace(): Promise<void> {
    return this.change((session) => this.openDefault(session))
  }

  /** Opens a Recent entry; returns 'missing' when its file or folder is gone. */
  openRecent(target: RecentTarget): Promise<'opened' | 'missing'> {
    return this.change(async (session) => {
      if (target.kind === 'default') {
        await this.openDefault(session)
        return 'opened'
      }
      const listed =
        session.state.recent.some((item) => isSameItem(item, target)) ||
        (target.kind === 'workspace' && this.isStored(target.path))
      if (!listed) {
        throw new Error(`Not in Recent: ${target.path}`)
      }
      if (target.kind === 'folder') {
        if (!(await isDirectory(target.path))) return 'missing'
        await this.addFolderTo(session, target.path)
        return 'opened'
      }
      if (await isSamePath(target.path, this.defaultFile())) {
        await this.openDefault(session)
        return 'opened'
      }
      if (!(await isFile(target.path))) return 'missing'
      const workspace = await loadWorkspaceFile(target.path)
      await this.withNamedLock(workspace.file, () =>
        this.switchTo(session, workspace, remembered(session.state, target.path))
      )
      return 'opened'
    })
  }

  removeRecent(target: RecentTarget): Promise<void> {
    return this.change(async (session) => {
      const recent = session.state.recent.filter((item) => !isSameItem(item, target))
      await this.saveState(session, { ...session.state, recent })
    })
  }

  clearRecent(): Promise<void> {
    return this.change(async (session) => {
      await this.saveState(session, { ...session.state, recent: [] })
    })
  }

  /** Shows a failure of an action started outside the window (e.g. the File menu). */
  report(error: unknown): Promise<void> {
    return this.change(() => {
      this.setNotice(message(error))
      return Promise.resolve()
    })
  }

  /** Where the folder picker starts: the folder holding the last folder added, while it exists. */
  async folderPickerStart(): Promise<string | undefined> {
    const { state } = await this.ready()
    const last = state.recent.find((item) => item.kind === 'folder')
    if (!last) return undefined
    const parent = dirname(last.path)
    return (await isDirectory(parent)) ? parent : undefined
  }

  /** The open workspace's map file for the chat: the one it names, else `<name>.workspace.md` beside it. */
  async instructionsFile(): Promise<string> {
    const { workspace } = await this.ready()
    return workspace.instructions ?? defaultInstructionsFile(workspace.file)
  }

  /**
   * The open workspace's `languageServers` block as its file has it now, unchecked; undefined
   * without one. Read from disk, as the user edits it by hand while the workspace is open.
   */
  async languageServerOptions(): Promise<Record<string, unknown> | undefined> {
    const { workspace } = await this.ready()
    await this.readLanguageServers(workspace)
    return workspace.languageServers
  }

  /** Takes the `languageServers` block the file has now; while it can't be read, the last one stays. */
  private async readLanguageServers(workspace: OpenWorkspace): Promise<void> {
    const read = await readWorkspaceFile(workspace.file).catch(() => null)
    if (read?.status === 'ok') keepLanguageServers(workspace, read.languageServers)
  }

  /** The open workspace's file. */
  async currentFile(): Promise<string> {
    return (await this.ready()).workspace.file
  }

  /**
   * Writes the open workspace with the `languageServers` block its file has now, so a save of the
   * app's own (folders, terminals) never puts back a block the user has since edited.
   */
  private async saveOpen(workspace: OpenWorkspace, contents: WorkspaceContents): Promise<void> {
    keepLanguageServers(workspace, await writeWorkspaceFileKeepingOptions(workspace.file, contents))
  }

  /** Hatfield's own workspaces folder: the default workspace and where Save As suggests saving. */
  workspacesFolder(): string {
    return join(this.dataDir(), 'workspaces')
  }

  private defaultFile(): string {
    return join(this.workspacesFolder(), `default${WORKSPACE_FILE_EXTENSION}`)
  }

  private defaultLockFile(): string {
    return join(this.workspacesFolder(), 'default.lock')
  }

  private isStored(path: string): boolean {
    return (
      dirname(path) === this.workspacesFolder() &&
      path.endsWith(WORKSPACE_FILE_EXTENSION) &&
      path !== this.defaultFile()
    )
  }

  /** Workspace files saved in Hatfield's workspaces folder, by name. */
  private async storedWorkspaceFiles(): Promise<string[]> {
    let names: string[]
    try {
      names = await readdir(this.workspacesFolder())
    } catch {
      return []
    }
    return names
      .map((name) => join(this.workspacesFolder(), name))
      .filter((path) => this.isStored(path))
      .toSorted((a, b) => a.localeCompare(b))
  }

  private stateFile(): string {
    return join(this.dataDir(), 'state.json')
  }

  /** Where a named workspace's lock lives, by its resolved path, so a symlink locks the same file. */
  private async namedLockFile(file: string): Promise<{ key: string; path: string }> {
    const canonical = await realpath(file).catch(async () =>
      join(await realpath(dirname(file)).catch(() => dirname(file)), basename(file))
    )
    const key = createHash('sha256').update(canonical).digest('hex')
    return { key, path: join(this.workspacesFolder(), 'locks', `${key}.lock`) }
  }

  /** The named workspace's lock; null while another window holds it. */
  private async acquireNamedLock(file: string): Promise<NamedLock | null> {
    const { key, path } = await this.namedLockFile(file)
    if (this.namedLock?.key === key) return this.namedLock
    const lock = await acquireDefaultWorkspaceLock(path)
    return lock === null ? null : { key, file: path, lock }
  }

  /**
   * Runs a switch to the named workspace `file` holding its lock, refusing one another window has
   * open; the lock of the workspace left behind is let go once the switch is made.
   */
  private async withNamedLock(file: string, run: () => Promise<void>): Promise<void> {
    const lock = await this.acquireNamedLock(file)
    if (lock === null)
      throw new Error(`${workspaceFileName(file)} is already open in another Hatfield 360 window.`)
    const previous = this.namedLock
    try {
      await run()
    } catch (error) {
      if (lock !== previous) await lock.lock.release().catch(() => undefined)
      throw error
    }
    this.namedLock = lock
    if (previous !== null && previous !== lock) await this.releaseNamedLock(previous)
  }

  /** A removed generated workspace leaves no lock file behind: nothing can open it again. */
  private async removeNamedLockFile(file: string): Promise<void> {
    await unlink((await this.namedLockFile(file)).path).catch(() => undefined)
  }

  private async releaseNamedLock(held: NamedLock): Promise<void> {
    if (this.namedLock === held) this.namedLock = null
    await held.lock
      .release()
      .catch((error: unknown) => console.error('Releasing workspace lock failed:', error))
  }

  private async acquireDefaultLock(): Promise<boolean> {
    if (this.defaultLock !== null) return true
    const lock = await acquireDefaultWorkspaceLock(this.defaultLockFile())
    if (lock === null) return false
    this.defaultLock = lock
    return true
  }

  private async releaseDefaultLock(): Promise<void> {
    const lock = this.defaultLock
    this.defaultLock = null
    if (lock !== null) await lock.release()
  }

  private async isUnusedGeneratedWorkspace(workspace: OpenWorkspace): Promise<boolean> {
    if (!workspace.generated || workspace.isDefault) return false
    if (workspace.folders.length > 0) return false
    if ((workspace.terminals?.tabs.length ?? 0) > 0) return false
    if (workspace.instructions !== undefined || workspace.languageServers !== undefined)
      return false
    if (await isFile(defaultInstructionsFile(workspace.file))) return false
    const read = await readWorkspaceFile(workspace.file).catch(() => null)
    if (read === null || read.status !== 'ok') return false
    return (
      read.folders.length === 0 &&
      (read.terminals?.tabs.length ?? 0) === 0 &&
      read.instructions === undefined &&
      read.languageServers === undefined
    )
  }

  private async openDefault(session: Session): Promise<void> {
    if (session.workspace.isDefault) return
    const acquired = await this.acquireDefaultLock()
    if (!acquired) {
      throw new Error('Default Workspace is already open in another Hatfield 360 window.')
    }
    try {
      const workspace = await loadDefaultWorkspace(this.defaultFile())
      await this.switchTo(session, workspace, { ...session.state, current: null })
    } catch (error) {
      await this.releaseDefaultLock().catch(() => undefined)
      throw error
    }
    if (this.namedLock !== null) await this.releaseNamedLock(this.namedLock)
  }

  // The session changes only after the write succeeds, so main never runs ahead of what the window shows.
  private async saveState(session: Session, state: AppState): Promise<void> {
    await writeAppState(this.stateFile(), state)
    session.state = state
  }

  private async switchTo(
    session: Session,
    workspace: OpenWorkspace,
    state: AppState,
    keepTerminals = false,
    cleanupGenerated: PreviousGeneratedCleanup = 'auto'
  ): Promise<void> {
    const previous = session.workspace
    const sameFile = await isSamePath(previous.file, workspace.file)
    const removePrevious =
      !sameFile &&
      (cleanupGenerated === 'always'
        ? previous.generated === true && !previous.isDefault
        : cleanupGenerated === 'auto' && (await this.isUnusedGeneratedWorkspace(previous)))
    const nextState = removePrevious
      ? {
          ...state,
          recent: state.recent.filter(
            (item) => !(item.kind === 'workspace' && item.path === previous.file)
          )
        }
      : state
    await this.saveState(session, nextState)
    if (!keepTerminals) this.terminalGeneration += 1
    session.workspace = workspace
    if (previous.isDefault && !workspace.isDefault) {
      await this.releaseDefaultLock().catch((error: unknown) =>
        console.error('Releasing default workspace lock failed:', error)
      )
    }
    if (removePrevious) {
      await unlink(previous.file).catch((error: unknown) => {
        if (!hasCode(error, 'ENOENT')) {
          console.error('Removing generated workspace failed:', error)
        }
      })
      await this.removeNamedLockFile(previous.file)
    }
  }

  private setNotice(text: string): void {
    this.noticeCount += 1
    this.notice = { id: this.noticeCount, message: text }
  }

  private async publish(): Promise<void> {
    const view = await this.view()
    for (const listener of this.listeners) listener(view)
  }

  private async addFolderTo(session: Session, folder: string): Promise<boolean> {
    const { workspace } = session
    if (workspace.problem) throw new Error(workspace.problem)
    if (!(await isDirectory(folder))) throw new Error(`Not a folder: ${folder}`)
    // Recent first: if it can't be saved, the folder isn't added either.
    const recent = withRecent(session.state.recent, { kind: 'folder', path: folder })
    await this.saveState(session, { ...session.state, recent })
    const listed = workspace.folders.find((entry) => entry.path === folder)
    if (listed?.kind === 'project') return false
    const folders = listed
      ? workspace.folders.map((entry) =>
          entry.path === folder ? { ...entry, kind: 'project' as const } : entry
        )
      : [
          ...workspace.folders,
          { path: folder, kind: (await isRepositoryRoot(folder)) ? 'project' : 'folder' } as const
        ]
    await this.saveOpen(workspace, { ...workspace, folders })
    workspace.folders = folders
    return true
  }

  private ready(): Promise<Session> {
    this.session ??= this.start()
    return this.session
  }

  private async createGeneratedWorkspace(): Promise<Session> {
    const { file } = await createGeneratedWorkspaceFile(this.workspacesFolder())
    this.namedLock = await this.acquireNamedLock(file)
    // Preserve `current` so another instance's last workspace (or default) stays intact on next launch.
    const latest = await readAppState(this.stateFile())
    const nextState: AppState = {
      current: latest.current,
      recent: withRecent(latest.recent, { kind: 'workspace', path: file })
    }
    try {
      await writeAppState(this.stateFile(), nextState)
    } catch (error) {
      console.error('Updating recent workspaces failed:', error)
    }
    return {
      workspace: { file, isDefault: false, generated: true, folders: [], problem: null },
      state: nextState
    }
  }

  private async loadLockedDefaultWorkspace(): Promise<OpenWorkspace> {
    try {
      return await loadDefaultWorkspace(this.defaultFile())
    } catch (error) {
      await this.releaseDefaultLock().catch(() => undefined)
      throw error
    }
  }

  /** Reopens the workspace that was open last; opens a generated workspace on `--new-workspace` or when default is held. */
  private async start(): Promise<Session> {
    const state = await readAppState(this.stateFile())
    if (this.startWithNewWorkspace()) {
      return this.createGeneratedWorkspace()
    }
    if (state.current && !(await isSamePath(state.current, this.defaultFile()))) {
      let workspace: OpenWorkspace
      try {
        workspace = await loadWorkspaceFile(state.current)
      } catch (error) {
        if (await this.acquireDefaultLock()) {
          const fallback = await this.loadLockedDefaultWorkspace()
          this.setNotice(`${message(error)} Opened the default workspace instead.`)
          return {
            workspace: fallback,
            state: { ...state, current: null }
          }
        }
        this.setNotice(
          `${message(error)} Default Workspace is open in another window, so a new workspace was opened instead.`
        )
        return this.createGeneratedWorkspace()
      }
      this.namedLock = await this.acquireNamedLock(workspace.file)
      if (this.namedLock !== null) return { workspace, state }
      this.setNotice(
        `${workspaceFileName(workspace.file)} is open in another Hatfield 360 window, so a new workspace was opened instead.`
      )
      return this.createGeneratedWorkspace()
    }
    if (await this.acquireDefaultLock()) {
      return {
        workspace: await this.loadLockedDefaultWorkspace(),
        state: { ...state, current: null }
      }
    }
    return this.createGeneratedWorkspace()
  }

  /** Releases the workspace locks and deletes a still-empty generated workspace on exit. */
  async shutdown(): Promise<void> {
    try {
      if (this.session !== null) {
        const session = await this.session.catch(() => null)
        if (session !== null && (await this.isUnusedGeneratedWorkspace(session.workspace))) {
          const unusedFile = session.workspace.file
          await unlink(unusedFile).catch((error: unknown) => {
            if (!hasCode(error, 'ENOENT')) {
              console.error('Removing empty generated workspace failed:', error)
            }
          })
          await this.removeNamedLockFile(unusedFile)
          const latest = await readAppState(this.stateFile())
          const recent = latest.recent.filter(
            (item) => !(item.kind === 'workspace' && item.path === unusedFile)
          )
          if (recent.length !== latest.recent.length) {
            await writeAppState(this.stateFile(), { ...latest, recent }).catch((error: unknown) =>
              console.error('Updating recent workspaces on exit failed:', error)
            )
          }
        }
      }
    } finally {
      if (this.namedLock !== null) await this.releaseNamedLock(this.namedLock)
      await this.releaseDefaultLock()
    }
  }

  async savedPane(generation: number, paneId: string): Promise<PaneLeaf | undefined> {
    const { workspace } = await this.ready()
    if (generation !== this.terminalGeneration) return undefined
    const find = (node: PaneLayout): PaneLeaf | undefined =>
      node.kind === 'pane'
        ? node.id === paneId
          ? node
          : undefined
        : (find(node.first) ?? find(node.second))
    for (const tab of workspace.terminals?.tabs ?? []) {
      const pane = find(tab.layout)
      if (pane) return pane
    }
    return undefined
  }

  freezeTerminals(): Promise<unknown> {
    this.terminalsFrozen = true
    return this.queue
  }

  checkpointTerminals(
    generation: number,
    layout: TerminalLayout,
    ended: Set<string>
  ): Promise<string[] | null> {
    if (this.terminalsFrozen) return Promise.resolve(null)
    const run = this.queue.then(async () => {
      const { workspace } = await this.ready()
      if (generation !== this.terminalGeneration) return null
      if (!workspace.terminals && layout.tabs.length === 0) return []
      if (workspace.problem) throw new Error(workspace.problem)
      const previous = new Map<string, PaneLeaf>()
      const remember = (node: PaneLayout): void => {
        if (node.kind === 'pane') previous.set(node.id, node)
        else {
          remember(node.first)
          remember(node.second)
        }
      }
      for (const tab of workspace.terminals?.tabs ?? []) remember(tab.layout)
      const retain = (node: PaneLayout): PaneLayout =>
        node.kind === 'split'
          ? { ...node, first: retain(node.first), second: retain(node.second) }
          : ended.has(node.id)
            ? (previous.get(node.id) ?? node)
            : node
      const tabs = layout.tabs.map((tab) => ({ ...tab, layout: retain(tab.layout) }))
      const held = new Set<string>()
      const collect = (node: PaneLayout): void => {
        if (node.kind === 'split') {
          collect(node.first)
          collect(node.second)
        } else if (node.agent) {
          const key = pinKey({ ...node.agent, cwd: node.cwd })
          if (key) held.add(key)
        }
      }
      for (const tab of tabs) collect(tab.layout)
      // A pin or mute outlives its pane only as far as the saved layout: a closed conversation drops it.
      const pinned = layout.pinned?.filter((key) => held.has(key)) ?? []
      const muted = layout.muted?.filter((key) => held.has(key)) ?? []
      layout = {
        tabs,
        activeTabId: layout.activeTabId,
        ...(pinned.length ? { pinned } : {}),
        ...(muted.length ? { muted } : {})
      }
      const kept = [...pinned, ...muted]
      if (JSON.stringify(workspace.terminals) === JSON.stringify(layout)) return kept
      await this.saveOpen(workspace, { ...workspace, terminals: layout })
      workspace.terminals = layout
      return kept
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  private change<T>(apply: (session: Session) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const session = await this.ready()
      const notice = this.notice
      this.notice = null
      let result: T
      try {
        result = await apply(session)
      } catch (error) {
        this.notice = notice
        // Part of a failed change may already be saved; the window must still show what main has.
        await this.publish().catch((publishError: unknown) => console.error(publishError))
        throw error
      }
      await this.publish()
      return result
    })
    this.queue = run.catch(() => undefined)
    return run
  }
}

function keepLanguageServers(
  workspace: OpenWorkspace,
  languageServers: Record<string, unknown> | undefined
): void {
  if (languageServers === undefined) delete workspace.languageServers
  else workspace.languageServers = languageServers
}

/** App state with the workspace file open and most recent. */
function remembered(state: AppState, file: string): AppState {
  return { current: file, recent: withRecent(state.recent, { kind: 'workspace', path: file }) }
}

function isSameItem(item: RecentItem, target: RecentTarget): boolean {
  return item.kind === target.kind && item.path === target.path
}
