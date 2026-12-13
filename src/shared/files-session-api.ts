/** How a Markdown tab shows its file: the source, the source beside its rendered preview, or the preview. */
export type MarkdownMode = 'source' | 'split' | 'preview'

/**
 * An open editor tab: its file, its cursor, scroll and folds as the editor saved them (a JSON
 * object only the editor reads, or null), and for a Markdown file how it is shown.
 */
export type EditorTabSession = { path: string; view: unknown; markdownMode: MarkdownMode }

/** How a workspace's Files view was left: restored when the workspace opens again. */
export type FilesSession = {
  /** Folders expanded in the tree. */
  expanded: string[]
  hideIgnored: boolean
  /** In tab-bar order. */
  tabs: EditorTabSession[]
  activePath: string | null
  /** Closed tabs Reopen Closed Tab brings back, the latest first. */
  recentlyClosed: { path: string; markdownMode: MarkdownMode }[]
  /** Files Search Everywhere lists before anything is typed, the latest first. */
  recentFiles: string[]
}

export const EMPTY_FILES_SESSION: FilesSession = {
  expanded: [],
  hideIgnored: false,
  tabs: [],
  activePath: null,
  recentlyClosed: [],
  recentFiles: []
}

export const FILES_SESSION_CHANNELS = {
  get: 'files-session:get',
  save: 'files-session:save'
} as const

/** `workspace` is the workspace file, or null for the default workspace. */
export type FilesSessionApi = {
  getFilesSession: (workspace: string | null) => Promise<FilesSession>
  saveFilesSession: (workspace: string | null, session: FilesSession) => Promise<void>
}
