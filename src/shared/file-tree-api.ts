/** One entry of a listed folder. A symlink is listed as what it points at. */
export type DirectoryEntry = {
  name: string
  path: string
  kind: 'directory' | 'file'
  symlink: boolean
  /** Ignored by git; always false in plain folders. */
  ignored: boolean
  /** A folder the user excluded (Mark Directory as Excluded); not what is inside it. */
  excluded: boolean
}

export type DirectoryListing =
  | { path: string; status: 'ok'; entries: DirectoryEntry[] }
  | { path: string; status: 'error'; message: string }

export const FILE_TREE_CHANNELS = {
  list: 'file-tree:list',
  watch: 'file-tree:watch',
  changed: 'file-tree:changed',
  copyPath: 'file-tree:copy-path',
  reveal: 'file-tree:reveal',
  trash: 'file-tree:trash',
  rename: 'file-tree:rename',
  move: 'file-tree:move',
  moveInto: 'file-tree:move-into',
  copyInto: 'file-tree:copy-into',
  copyIn: 'file-tree:copy-in',
  create: 'file-tree:create'
} as const

/** What a move or copy of several entries did: the paths they now have, and each one that failed with why. */
export type TransferResult = {
  paths: string[]
  failures: { path: string; message: string }[]
}

/** How Copy Path writes a path: as is, or from the root folder it is under. */
export type PathForm = 'absolute' | 'relative'

/** Lines of a file, from 1, that Copy Reference adds to its path. */
export type LineRange = { start: number; end: number }

export type FileTreeApi = {
  /** Lists a folder inside the workspace's folders or worktrees: folders first, then files, by name. */
  listDirectory: (path: string) => Promise<DirectoryListing>
  /** The folders to watch, replacing the previous set; folders outside the workspace are skipped. */
  watchDirectories: (paths: string[]) => Promise<void>
  /** A watched folder changed (an entry or the ignore rules over it); list it again. */
  subscribeDirectoryChanges: (callback: (paths: string[]) => void) => () => void
  /**
   * Puts a path inside the workspace on the clipboard; `relative` is from its root folder. With
   * `lines`, a reference: `path:12`, or `path:12-15` for more than one line.
   */
  copyPath: (path: string, form: PathForm, lines?: LineRange) => Promise<void>
  /** Shows a file or folder inside the workspace in the system file manager. */
  revealPath: (path: string) => Promise<void>
  /** Moves files and folders inside the workspace to the system trash; never a root folder or one holding a root. */
  trashPaths: (paths: string[]) => Promise<void>
  /** Renames a file or folder inside the workspace within its folder, never over an existing name; resolves with the new path. */
  renamePath: (path: string, name: string) => Promise<string>
  /**
   * Moves a file or folder inside the workspace to `target`, a new path in an existing folder inside
   * it, never over an existing entry; resolves with `target`.
   */
  movePath: (path: string, target: string) => Promise<string>
  /** Moves entries inside the workspace into `folder` under their own names, never over an existing entry. */
  movePathsInto: (paths: string[], folder: string) => Promise<TransferResult>
  /** Copies entries inside the workspace into `folder`; a copy whose name is taken gets `name (1)`, `name (2)`… */
  copyPathsInto: (paths: string[], folder: string) => Promise<TransferResult>
  /** Copies files and folders the user dropped from outside the app into `folder` inside the workspace, named as copies are. */
  copyDroppedFiles: (files: File[], folder: string) => Promise<TransferResult>
  /**
   * Creates an empty file or a folder in a workspace folder, never over an existing name; `name` may
   * hold `/`-separated folders, created as needed. Resolves with the new path.
   */
  createEntry: (folder: string, name: string, kind: DirectoryEntry['kind']) => Promise<string>
}
