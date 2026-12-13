/** What the editor reads of a file, in bytes: no more crosses from main. */
export const EDITOR_FILE_LIMITS = {
  /** Larger files open read-only, showing about this much of their start. */
  editable: 4 * 1024 * 1024,
  /** A NUL byte this early marks a binary file. */
  sniff: 8000
} as const

/**
 * A file as the editor gets it. `version` changes whenever the file on disk does: a hash of a text
 * file's bytes, so the app's own save of the same text keeps it. `outside` marks a file outside the
 * workspace (a system file, a language's standard library), which is read-only.
 */
export type EditorFile =
  | { kind: 'text'; text: string; version: string; outside?: true }
  /** Over the editable limit: its start, read-only. */
  | { kind: 'large'; text: string; size: number; version: string; outside?: true }
  | { kind: 'binary'; size: number; version: string }
  | { kind: 'missing' }

export type EditorWriteResult =
  | { status: 'saved'; version: string }
  /** The file no longer has the version the text was based on; nothing was written. */
  | { status: 'changed' }

/** Uncommitted changes (against HEAD), or the current branch's pull request (since it left its base). */
export type ChangeMarkerBase = 'head' | 'pull-request'

/**
 * A file's text at the commit its change markers compare with, or `none`: no markers for a file
 * outside a repository, one git doesn't track (untracked or ignored), or a binary or very large one.
 * A tracked file the commit doesn't have yet has empty text: all of it is added.
 */
export type EditorBaseText = { status: 'text'; text: string } | { status: 'none' }

/** The commit that last changed some of a file's lines, as `git blame` names it. */
export type BlameCommit = {
  hash: string
  author: string
  /** When the author made it, in milliseconds since the epoch. */
  authorTime: number
  summary: string
  /** The whole commit message. */
  message: string
}

/**
 * Who last changed each line of the editor's text: `lines[i]` is the hash of line i+1's commit in
 * `commits`, or null for a line not committed yet. `none` for a file outside a repository, one git
 * doesn't track, or a binary one.
 */
export type EditorBlame =
  | { status: 'blame'; commits: Record<string, BlameCommit>; lines: (string | null)[] }
  | { status: 'none' }

/** The raster image formats a Markdown preview shows from the workspace; never SVG, which can run script. */
export type EditorImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

/** An image a Markdown preview shows, at most this many bytes. */
export const EDITOR_IMAGE_LIMIT = 10 * 1024 * 1024

/** An image file's bytes, checked to be the type its extension names. */
export type EditorImage = { bytes: Uint8Array<ArrayBuffer>; type: EditorImageType }

export const EDITOR_CHANNELS = {
  read: 'editor:read-file',
  readImage: 'editor:read-image',
  baseText: 'editor:base-text',
  blame: 'editor:blame',
  write: 'editor:write-file',
  release: 'editor:release-file',
  changed: 'editor:files-changed',
  save: 'editor:save',
  setUnsaved: 'editor:set-unsaved',
  closeRequested: 'editor:close-requested',
  answerClose: 'editor:answer-close'
} as const

export type EditorApi = {
  /**
   * Reads a file inside the workspace's folders or worktrees, or one this page holds from where it
   * read it. `missing` only for a path it holds or one whose folder is in the workspace.
   */
  readTextFile: (path: string) => Promise<EditorFile>
  /**
   * Reads a PNG, JPEG, GIF or WebP image inside the workspace's folders or worktrees, up to
   * `EDITOR_IMAGE_LIMIT`; null for any other file, or one that is missing or outside them.
   */
  readImage: (path: string) => Promise<EditorImage | null>
  /**
   * Replaces a text file atomically, keeping its permissions: one inside the workspace, or one this
   * page read and hasn't released, as long as the path still leads to the same file.
   */
  writeTextFile: (
    path: string,
    contents: string,
    /** The version the text was based on, or null to overwrite whatever is there. */
    base: string | null
  ) => Promise<EditorWriteResult>
  /** The file's text at what one set of change markers compares with: HEAD, or where the branch's pull request left its base. */
  readBaseText: (path: string, base: ChangeMarkerBase) => Promise<EditorBaseText>
  /** Who last changed each line of `contents`, the editor's text of `path` (unsaved edits included). */
  blameText: (path: string, contents: string) => Promise<EditorBlame>
  /** The editor no longer holds the file: outside the workspace, it can't be written any more. */
  releaseTextFile: (path: string) => Promise<void>
  /** Files this page holds changed, appeared or went away on disk (including its own saves). */
  subscribeFileChanges: (callback: (paths: string[]) => void) => () => void
  /** File > Save was chosen; save the active editor tab. */
  subscribeSaveCommand: (callback: () => void) => () => void
  /** Whether any editor tab has unsaved changes; while it does, closing the window or quitting asks first. */
  setUnsavedChanges: (unsaved: boolean) => Promise<void>
  /** The window is closing or the app quitting with unsaved changes; answer with `answerCloseRequest`. */
  subscribeCloseRequest: (callback: () => void) => () => void
  /** Go on closing (the changes were saved or discarded), or cancel it. */
  answerCloseRequest: (proceed: boolean) => Promise<void>
}
