import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MailNames } from './mail-names'
import { peerNamesFile } from './peer-names-file'

describe('peerNamesFile', () => {
  const folders: string[] = []
  afterEach(async () => {
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  })
  async function file() {
    const folder = await mkdtemp(join(tmpdir(), 'h360-peer-names-'))
    folders.push(folder)
    return join(folder, 'peer-names.json')
  }

  it('returns what was saved, preserving conversation and issued order', async () => {
    const path = await file()
    const store = peerNamesFile(() => path)
    const saved = {
      conversations: [
        { conversation: '["agy","7346ae7c-f1d4-49ff-87a4-882e09609712",null]', name: 'heron-404' },
        { conversation: '["hatfield","42","/work/app"]', name: 'otter-217' }
      ],
      issued: ['heron-404', 'otter-217', 'lynx-108']
    }
    await store.save(saved)
    expect(await peerNamesFile(() => path).load()).toEqual(saved)
  })

  it('holds nothing when the file is missing', async () => {
    const path = await file()
    expect(await peerNamesFile(() => path).load()).toEqual({ conversations: [], issued: [] })
  })

  it('preserves unreadable JSON rather than replacing it', async () => {
    const path = await file()
    await writeFile(path, '{ not json')
    const store = peerNamesFile(() => path)
    await expect(store.load()).rejects.toThrow(SyntaxError)
    await expect(store.save({ conversations: [], issued: ['otter-217'] })).rejects.toThrow(
      'refusing to overwrite'
    )
    expect(await readFile(path, 'utf8')).toBe('{ not json')
  })

  it('preserves a malformed top-level peer names file', async () => {
    const path = await file()
    await writeFile(path, '[]')
    const store = peerNamesFile(() => path)
    await expect(store.load()).rejects.toThrow('Invalid peer names file')
    await expect(store.save({ conversations: [], issued: [] })).rejects.toThrow(
      'refusing to overwrite'
    )
    expect(await readFile(path, 'utf8')).toBe('[]')
  })

  it('refuses invalid conversation or issued entries without overwriting the file', async () => {
    const path = await file()
    const invalidConversation = JSON.stringify({
      conversations: [{ conversation: '["claude","s1",null]', name: '' }],
      issued: []
    })
    await writeFile(path, invalidConversation)
    const first = peerNamesFile(() => path)
    await expect(first.load()).rejects.toThrow('Invalid peer name entry')
    await expect(first.save({ conversations: [], issued: [] })).rejects.toThrow(
      'refusing to overwrite'
    )
    expect(await readFile(path, 'utf8')).toBe(invalidConversation)

    const invalidIssued = JSON.stringify({ conversations: [], issued: ['otter-217', 42] })
    await writeFile(path, invalidIssued)
    const second = peerNamesFile(() => path)
    await expect(second.load()).rejects.toThrow('Invalid issued peer name')
    await expect(second.save({ conversations: [], issued: [] })).rejects.toThrow(
      'refusing to overwrite'
    )
    expect(await readFile(path, 'utf8')).toBe(invalidIssued)
  })

  it('refuses competing names for one conversation or one name for two conversations', async () => {
    const path = await file()
    const duplicateConversation = JSON.stringify({
      conversations: [
        { conversation: '["claude","s1",null]', name: 'otter-217' },
        { conversation: '["claude","s1",null]', name: 'lynx-333' }
      ],
      issued: ['otter-217', 'lynx-333']
    })
    await writeFile(path, duplicateConversation)
    const first = peerNamesFile(() => path)
    await expect(first.load()).rejects.toThrow('Ambiguous peer names')
    await expect(first.save({ conversations: [], issued: [] })).rejects.toThrow(
      'refusing to overwrite'
    )
    expect(await readFile(path, 'utf8')).toBe(duplicateConversation)

    const duplicateName = JSON.stringify({
      conversations: [
        { conversation: '["claude","s1",null]', name: 'otter-217' },
        { conversation: '["claude","s2",null]', name: 'otter-217' }
      ],
      issued: ['otter-217']
    })
    await writeFile(path, duplicateName)
    const second = peerNamesFile(() => path)
    await expect(second.load()).rejects.toThrow('Ambiguous peer names')
    await expect(second.save({ conversations: [], issued: [] })).rejects.toThrow(
      'refusing to overwrite'
    )
    expect(await readFile(path, 'utf8')).toBe(duplicateName)
  })

  it('caps conversations at 2,000 most recently active, protects worker names and leads, and keeps evicted names reserved in issued', async () => {
    const path = await file()
    // Newest first on disk: index 1999 is newest, index 0 is oldest.
    const conversations = Array.from({ length: 2_000 }, (_, offset) => {
      const index = 1_999 - offset
      return { conversation: `["claude","conv-${index}",null]`, name: `peer-${index}` }
    })
    const issued = conversations.map((entry) => entry.name)
    await peerNamesFile(() => path).save({ conversations, issued })

    const names = new MailNames({
      store: peerNamesFile(() => path),
      protected: () => ({
        names: new Set(['peer-1']),
        conversations: new Set(['["claude","conv-0",null]'])
      })
    })
    await names.load()
    const fresh = names.reopen('launch-new', '["claude","conv-2000",null]')
    await names.saved()

    const reloaded = await peerNamesFile(() => path).load()
    expect(reloaded.conversations).toHaveLength(2_000)
    expect(reloaded.conversations[0]).toEqual({
      conversation: '["claude","conv-2000",null]',
      name: fresh
    })
    const mapped = new Map(reloaded.conversations.map((entry) => [entry.conversation, entry.name]))
    // Protected lead conversation and protected worker name stay even as the oldest entries.
    expect(mapped.get('["claude","conv-0",null]')).toBe('peer-0')
    expect(mapped.get('["claude","conv-1",null]')).toBe('peer-1')
    // Oldest unprotected conversation is evicted from conversations but its name stays reserved in issued.
    expect(mapped.has('["claude","conv-2",null]')).toBe(false)
    expect(reloaded.issued).toContain('peer-2')
    expect(reloaded.issued).toHaveLength(2_001)
  })

  it('caps issued names at 50,000 without evicting mapped, live or protected names', async () => {
    const path = await file()
    // Newest first on disk: index 49999 is newest, index 0 is oldest.
    const issued = Array.from({ length: 50_000 }, (_, offset) => `old-${49_999 - offset}`)
    await peerNamesFile(() => path).save({
      conversations: [{ conversation: '["claude","kept",null]', name: 'old-0' }],
      issued
    })

    const names = new MailNames({
      store: peerNamesFile(() => path),
      protected: () => ({
        names: new Set(['old-1']),
        conversations: new Set()
      })
    })
    await names.load()
    const fresh = names.issue()
    await names.saved()

    const reloaded = await peerNamesFile(() => path).load()
    expect(reloaded.issued).toHaveLength(50_000)
    expect(reloaded.issued[0]).toBe(fresh)
    const set = new Set(reloaded.issued)
    expect(set.has('old-0')).toBe(true)
    expect(set.has('old-1')).toBe(true)
    expect(set.has('old-2')).toBe(false)
  })
})
