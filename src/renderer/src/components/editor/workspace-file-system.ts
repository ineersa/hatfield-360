import { Emitter } from '@codingame/monaco-vscode-api/vscode/vs/base/common/event'
import {
  Disposable,
  type IDisposable
} from '@codingame/monaco-vscode-api/vscode/vs/base/common/lifecycle'
import {
  basename,
  dirname,
  isEqual
} from '@codingame/monaco-vscode-api/vscode/vs/base/common/resources'
import type { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri'
import {
  FileSystemProviderCapabilities,
  FileSystemProviderError,
  FileSystemProviderErrorCode,
  FileType,
  type IFileChange,
  type IFileDeleteOptions,
  type IFileOverwriteOptions,
  type IFileSystemProviderWithFileReadWriteCapability,
  type IFileWriteOptions,
  type IStat
} from '@codingame/monaco-vscode-api/vscode/vs/platform/files/common/files'
import type { EditorFile } from '../../../../shared/editor-api'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const fileError = (message: string, code: FileSystemProviderErrorCode): FileSystemProviderError =>
  FileSystemProviderError.create(message, code)

/**
 * VS Code's view of `file:` URIs: files read and changed through main's guarded workspace access.
 * The editor's text models come from VS Code's text file service through it, so a tab, a peek and a
 * reference list share one model per file. Tabs save and reload their own files; writes, creations,
 * moves and deletions here come from a language server's workspace edits.
 */
export class WorkspaceFileSystem implements IFileSystemProviderWithFileReadWriteCapability {
  readonly capabilities: FileSystemProviderCapabilities =
    FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive
  readonly onDidChangeCapabilities = new Emitter<void>().event
  readonly onDidChangeFile = new Emitter<readonly IFileChange[]>().event
  /** Files a tab has just read, handed to VS Code instead of reading them again. */
  private readonly primed = new Map<string, EditorFile>()
  private readonly moved = new Emitter<{ from: URI; to: URI }>()
  /** A file or folder was moved or renamed here, by a language server's workspace edit. */
  readonly onDidMove = this.moved.event
  /** The version each file was last read at here; writing it back never replaces a newer one. */
  private readonly versions = new Map<string, string>()

  /** @param holds Whether a tab holds the file: main keeps watching it after VS Code's read. */
  constructor(private readonly holds: (path: string) => boolean) {}

  /**
   * Runs `open` with VS Code's reads of `path` answered by `file`, which a tab read a moment ago.
   * A model VS Code already has isn't read at all, so the file is never kept past `open`.
   */
  async withPrimed<T>(path: string, file: EditorFile, open: () => Promise<T>): Promise<T> {
    this.primed.set(path, file)
    try {
      return await open()
    } finally {
      this.primed.delete(path)
    }
  }

  private async editorFile(uri: URI): Promise<EditorFile> {
    const path = uri.fsPath
    const primed = this.primed.get(path)
    if (primed) return primed
    const file = await window.desktop.readTextFile(path)
    // A file read only for a peek or a definition isn't held for any tab.
    if (!this.holds(path)) await window.desktop.releaseTextFile(path)
    return file
  }

  async stat(uri: URI): Promise<IStat> {
    let file: EditorFile
    try {
      file = await this.editorFile(uri)
    } catch (error) {
      // A folder can't be read as a file; it can be listed.
      const listing = await window.desktop.listDirectory(uri.fsPath)
      if (listing.status !== 'ok') throw error
      return { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 }
    }
    if (file.kind === 'missing')
      throw fileError(`${uri.fsPath} not found`, FileSystemProviderErrorCode.FileNotFound)
    const size = file.kind === 'text' ? encoder.encode(file.text).byteLength : file.size
    return { type: FileType.File, ctime: 0, mtime: 0, size }
  }

  async readFile(uri: URI): Promise<Uint8Array> {
    // A tab saves its file itself, so the version its read primed would soon be stale.
    const forTab = this.primed.has(uri.fsPath)
    const file = await this.editorFile(uri)
    if (file.kind === 'missing') {
      this.versions.delete(uri.fsPath)
      throw fileError(`${uri.fsPath} not found`, FileSystemProviderErrorCode.FileNotFound)
    }
    if (forTab) this.versions.delete(uri.fsPath)
    else this.versions.set(uri.fsPath, file.version)
    if (file.kind === 'binary')
      throw fileError(`${uri.fsPath} is binary`, FileSystemProviderErrorCode.Unavailable)
    return encoder.encode(file.text)
  }

  watch(): IDisposable {
    return Disposable.None
  }

  readdir(): Promise<[string, FileType][]> {
    return Promise.resolve([])
  }

  /** Whether a file or folder is at `uri`. */
  private async exists(uri: URI): Promise<boolean> {
    try {
      await this.stat(uri)
      return true
    } catch {
      return false
    }
  }

  /**
   * A file read here is written back over the version it was read at only, so a change made on disk
   * since then is never lost; a file never read here is new, or replaced as `opts` allow.
   */
  async writeFile(uri: URI, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
    const path = uri.fsPath
    const base = this.versions.get(path) ?? null
    if (base === null && !(opts.create && opts.overwrite)) {
      const exists = await this.exists(uri)
      if (exists && !opts.overwrite)
        throw fileError(`${path} already exists`, FileSystemProviderErrorCode.FileExists)
      if (!exists && !opts.create)
        throw fileError(`${path} not found`, FileSystemProviderErrorCode.FileNotFound)
    }
    const written = await window.desktop.writeTextFile(path, decoder.decode(content), base)
    if (written.status === 'changed')
      throw fileError(
        `${path} changed on disk since it was read`,
        FileSystemProviderErrorCode.Unknown
      )
    this.versions.set(path, written.version)
  }

  async mkdir(uri: URI): Promise<void> {
    await window.desktop.createEntry(dirname(uri).fsPath, basename(uri), 'directory')
  }

  /** Into the system trash, so a server's deletion can be undone there. */
  async delete(uri: URI, _opts: IFileDeleteOptions): Promise<void> {
    await window.desktop.trashPaths([uri.fsPath])
    this.versions.delete(uri.fsPath)
  }

  /** A target the move may overwrite goes to the trash first, as a deletion would. */
  async rename(from: URI, to: URI, opts: IFileOverwriteOptions): Promise<void> {
    if (opts.overwrite && (await this.exists(to)))
      await this.delete(to, { recursive: true, useTrash: true, atomic: false })
    await (isEqual(dirname(from), dirname(to))
      ? window.desktop.renamePath(from.fsPath, basename(to))
      : window.desktop.movePath(from.fsPath, to.fsPath))
    this.versions.delete(from.fsPath)
    this.moved.fire({ from, to })
  }
}
