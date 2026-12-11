import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '../files/atomic-write'
import { isPlainObject } from '../../shared/plain-object'

type SavedPeerName = {
  conversation: string
  name: string
}

export type SavedPeerNames = {
  /** Most recently active conversation-to-name bindings first. */
  conversations: SavedPeerName[]
  /** Every issued peer name, most recently issued first, so names are never reused across restarts. */
  issued: string[]
}

export type PeerNamesStore = {
  load: () => Promise<SavedPeerNames>
  save: (names: SavedPeerNames) => Promise<void>
}

const text = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maxLength

function entry(value: unknown): SavedPeerName | undefined {
  if (!isPlainObject(value)) return undefined
  const { conversation, name } = value
  return text(conversation, 8192) && text(name, 4096) ? { conversation, name } : undefined
}

/** Peer names survive restarts; unreadable, malformed or ambiguous state must never be overwritten. */
export function peerNamesFile(path: () => string): PeerNamesStore {
  let writable = true
  return {
    load: async () => {
      try {
        const contents = await readFile(path(), 'utf8').catch((error: unknown) => {
          if (isPlainObject(error) && error.code === 'ENOENT')
            return '{"conversations":[],"issued":[]}'
          throw error
        })
        const saved: unknown = JSON.parse(contents)
        if (
          !isPlainObject(saved) ||
          !Array.isArray(saved.conversations) ||
          !Array.isArray(saved.issued)
        )
          throw new Error('Invalid peer names file.')
        const conversations: SavedPeerName[] = []
        const seenConversations = new Set<string>()
        const seenNames = new Set<string>()
        for (const raw of saved.conversations) {
          const parsed = entry(raw)
          if (!parsed) throw new Error('Invalid peer name entry; no names restored.')
          if (seenConversations.has(parsed.conversation) || seenNames.has(parsed.name))
            throw new Error('Ambiguous peer names; no names restored.')
          seenConversations.add(parsed.conversation)
          seenNames.add(parsed.name)
          conversations.push(parsed)
        }
        const issued: string[] = []
        for (const raw of saved.issued) {
          if (!text(raw, 4096)) throw new Error('Invalid issued peer name; no names restored.')
          issued.push(raw)
        }
        return { conversations, issued }
      } catch (error) {
        writable = false
        throw error
      }
    },
    save: (names) =>
      writable
        ? writeFileAtomic(
            path(),
            `${JSON.stringify(
              {
                conversations: names.conversations.map(({ conversation, name }) => ({
                  conversation,
                  name
                })),
                issued: [...names.issued]
              },
              null,
              2
            )}\n`
          )
        : Promise.reject(new Error('Peer names are unreadable; refusing to overwrite them.'))
  }
}
