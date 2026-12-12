import { app, type WebContents } from 'electron'
import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { CHAT_AGENT_CHANNELS, type ChatConfigId } from '../../shared/chat-agent-api'
import { fileRoots } from '../files/file-roots'
import { resolveInsideRoots } from '../files/path-containment'
import type { ChatProvider } from '../../shared/settings-api'
import { settingsStore } from '../settings/settings-store'
import { workspaceStore } from '../workspace/workspace-store'
import { ChatAgentSession } from './chat-agent'
import { claudeAgentCommand, hatfieldAgentCommand } from './chat-agent-launch'
import { WorkspaceMapFile } from './workspace-map-file'

const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isFile(),
    () => false
  )

/** The one workspace chat: started from the panel, ended by New chat, closing the panel or quitting. */
class ChatAgentHost {
  private current: { session: ChatAgentSession; cwd: string } | null = null
  /** Bumped by every start, so a start overtaken by a newer one ends its own session. */
  private generation = 0
  private readonly watched = new WeakSet<WebContents>()
  /** Ended chats whose agent is still on its way out; quitting waits for them. */
  private readonly ending = new Set<ChatAgentSession>()

  async start(
    owner: WebContents,
    requested: string | null
  ): Promise<{ chatId: string; provider: ChatProvider; cwd: string }> {
    this.end()
    const generation = ++this.generation
    const roots = (await fileRoots.current()).map((root) => root.path)
    const folders = (await workspaceStore.view()).folders
      .filter((folder) => !folder.missing)
      .map((folder) => folder.path)
    const cwd = requested !== null && roots.includes(requested) ? requested : roots[0]
    if (cwd === undefined) throw new Error('Add a folder to the workspace to chat about it.')
    const mapFile = new WorkspaceMapFile(await workspaceStore.instructionsFile())
    const { values } = await settingsStore.view()
    const provider = values['chat.provider']
    // Each provider remembers its own model and effort: neither takes the other's ids.
    const keys =
      provider === 'hatfield'
        ? ({ model: 'chat.hatfield.model', effort: 'chat.hatfield.effort' } as const)
        : ({ model: 'chat.model', effort: 'chat.effort' } as const)
    const session = new ChatAgentSession(
      {
        provider,
        command: async () =>
          provider === 'hatfield'
            ? hatfieldAgentCommand(
                await settingsStore.agentProfile('hatfield'),
                cwd,
                app.getVersion()
              )
            : claudeAgentCommand(
                await settingsStore.agentProfile('claude'),
                cwd,
                app.getVersion(),
                app.getPath('userData')
              ),
        cwd,
        additionalDirectories: folders.filter((folder) => folder !== cwd),
        mapFile,
        preferred: { model: values[keys.model], effort: values[keys.effort] }
      },
      (event) => {
        if (!owner.isDestroyed()) owner.send(CHAT_AGENT_CHANNELS.event, event)
      },
      (configId, value) => {
        const key = configId === 'model' ? keys.model : keys.effort
        settingsStore.update(key, value).catch((error: unknown) => {
          console.error('Saving the chat default failed:', error)
        })
      }
    )
    if (generation !== this.generation) {
      session.end()
      throw new Error('A newer chat was started.')
    }
    this.current = { session, cwd }
    if (!this.watched.has(owner)) {
      this.watched.add(owner)
      // Ends with the page, so a reload doesn't leave the agent running.
      owner.once('destroyed', () => this.end())
    }
    void session.open()
    return { chatId: session.id, provider, cwd }
  }

  /** The running chat with this id; a stale id (an ended chat) is refused. */
  chat(chatId: string): ChatAgentSession {
    if (this.current?.session.id !== chatId) throw new Error('That chat has ended.')
    return this.current.session
  }

  end(chatId?: string): void {
    // An end without an id also cancels a start still on its way.
    if (chatId === undefined) this.generation++
    if (!this.current || (chatId !== undefined && this.current.session.id !== chatId)) return
    const { session } = this.current
    session.end()
    this.current = null
    this.ending.add(session)
    void session.exited().then(() => this.ending.delete(session))
  }

  /** Ends the chat and settles once every ended chat's agent has exited, so quitting leaves none running. */
  async endAndWait(): Promise<void> {
    this.end()
    await Promise.all(Array.from(this.ending, (session) => session.exited()))
  }

  setConfig(chatId: string, configId: ChatConfigId, value: string): Promise<void> {
    return this.chat(chatId).setConfig(configId, value)
  }

  /** A reply's file paths, relative to the chat's folder or any workspace root, inside the roots. */
  async resolvePaths(chatId: string, paths: string[]): Promise<(string | null)[]> {
    const { cwd } = this.current?.session.id === chatId ? this.current : { cwd: null }
    const roots = (await fileRoots.current()).map((root) => root.path)
    const bases = [...(cwd ? [cwd] : []), ...roots]
    return Promise.all(
      paths.map(async (path) => {
        for (const candidate of isAbsolute(path) ? [path] : bases.map((base) => join(base, path))) {
          if (!(await isFile(candidate))) continue
          if ((await resolveInsideRoots(candidate, roots)) !== null) return candidate
        }
        return null
      })
    )
  }

  async mapFile(): Promise<string> {
    return new WorkspaceMapFile(await workspaceStore.instructionsFile()).ensure()
  }
}

export const chatAgentHost = new ChatAgentHost()
