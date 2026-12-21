import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { workerRecordsFile } from './worker-records-file'
import { ClosedWorkers } from './closed-workers'

describe('workerRecordsFile', () => {
  const folders: string[] = []
  afterEach(async () => {
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  })
  async function file() {
    const folder = await mkdtemp(join(tmpdir(), 'h360-workers-'))
    folders.push(folder)
    return join(folder, 'closed-workers.json')
  }
  const otter = {
    lead: 'lead-session',
    name: 'otter-217',
    provider: 'claude' as const,
    sessionId: 'worker-session',
    folder: 'app',
    path: '/work/app'
  }

  it('returns what was saved, of every provider', async () => {
    const path = await file()
    const records = workerRecordsFile(() => path)
    const heron = {
      ...otter,
      name: 'heron-404',
      provider: 'agy' as const,
      sessionId: '7346ae7c-f1d4-49ff-87a4-882e09609712'
    }
    await records.save([otter, heron])
    expect(await workerRecordsFile(() => path).load()).toEqual([otter, heron])
  })

  it('holds nothing when the file is missing', async () => {
    const path = await file()
    expect(await workerRecordsFile(() => path).load()).toEqual([])
  })

  it('preserves unreadable state rather than replacing it with new relations', async () => {
    const path = await file()
    await writeFile(path, '{ not json')
    const records = workerRecordsFile(() => path)
    await expect(records.load()).rejects.toThrow(SyntaxError)
    await expect(records.save([otter])).rejects.toThrow('refusing to overwrite')
    expect(await readFile(path, 'utf8')).toBe('{ not json')
  })

  it('preserves a non-array records file', async () => {
    const path = await file()
    await writeFile(path, '{}')
    const records = workerRecordsFile(() => path)
    await expect(records.load()).rejects.toThrow('Invalid worker records file')
    await expect(records.save([])).rejects.toThrow('refusing to overwrite')
    expect(await readFile(path, 'utf8')).toBe('{}')
  })

  it('refuses competing names for the same conversation without overwriting the evidence', async () => {
    const path = await file()
    const contents = JSON.stringify([otter, { ...otter, name: 'lynx-333', lead: 'other-lead' }])
    await writeFile(path, contents)
    const records = workerRecordsFile(() => path)
    await expect(records.load()).rejects.toThrow('Ambiguous worker records')
    await expect(records.save([])).rejects.toThrow('refusing to overwrite')
    expect(await readFile(path, 'utf8')).toBe(contents)
  })

  it('refuses the same worker name assigned to two conversations', async () => {
    const path = await file()
    await writeFile(path, JSON.stringify([otter, { ...otter, sessionId: 'different-session' }]))
    const records = workerRecordsFile(() => path)
    await expect(records.load()).rejects.toThrow('Ambiguous worker records')
    await expect(records.save([])).rejects.toThrow('refusing to overwrite')
  })

  it('keeps the most recently closed twenty without discarding active workers', async () => {
    const path = await file()
    const fileStore = workerRecordsFile(() => path)
    const records = new ClosedWorkers(fileStore.save)
    for (let index = 0; index < 19; index++)
      records.add({ ...otter, name: `old-${index}`, sessionId: `old-${index}` })
    for (let index = 0; index < 4; index++) {
      records.attached(`active-${index}`, true)
      records.add({ ...otter, name: `active-${index}`, sessionId: `active-${index}` })
    }
    expect(records.entries()).toHaveLength(23)
    records.attached('active-2', false)
    records.attached('active-0', false)
    records.attached('active-3', false)
    records.attached('active-1', false)
    await records.saved()
    const saved = await fileStore.load()
    expect(saved).toHaveLength(20)
    expect(saved.slice(0, 4).map((entry) => entry.name)).toEqual([
      'active-1',
      'active-3',
      'active-0',
      'active-2'
    ])
    expect(saved.at(-1)?.name).toBe('old-3')
  })

  it('refuses partial restoration from an invalid records file', async () => {
    const path = await file()
    await writeFile(
      path,
      JSON.stringify([
        otter,
        { ...otter, provider: 'other' },
        { ...otter, sessionId: '' },
        { ...otter, path: undefined },
        'text'
      ])
    )
    const records = workerRecordsFile(() => path)
    await expect(records.load()).rejects.toThrow('Invalid worker record')
    await expect(records.save([])).rejects.toThrow('refusing to overwrite')
  })

  it('persists requested settings while keeping older records without requested distinct from defaults', async () => {
    const path = await file()
    const withRequested = {
      ...otter,
      requested: { model: 'claude-sonnet', reasoning: 'high' }
    }
    const defaultsOnly = {
      ...otter,
      name: 'heron-404',
      sessionId: 'defaults-session',
      requested: { model: null, reasoning: null }
    }
    const legacy = {
      ...otter,
      name: 'lynx-333',
      sessionId: 'legacy-session'
    }
    const store = workerRecordsFile(() => path)
    await store.save([withRequested, defaultsOnly, legacy])
    const loaded = await workerRecordsFile(() => path).load()
    expect(loaded).toEqual([withRequested, defaultsOnly, legacy])
    expect(loaded[2]).not.toHaveProperty('requested')
  })

  it('treats malformed requested settings as absent without dropping the record or blocking saves', async () => {
    const path = await file()
    const heron = {
      ...otter,
      name: 'heron-404',
      sessionId: 'heron-session',
      requested: { model: 'sonnet', reasoning: 'high' }
    }
    await writeFile(
      path,
      JSON.stringify([
        { ...otter, requested: { model: 'x' } },
        heron,
        {
          ...otter,
          name: 'lynx-333',
          sessionId: 'lynx-session',
          requested: { model: '--bad-flag', reasoning: null }
        }
      ])
    )
    const store = workerRecordsFile(() => path)
    const loaded = await store.load()
    expect(loaded).toEqual([
      otter,
      heron,
      { ...otter, name: 'lynx-333', sessionId: 'lynx-session' }
    ])
    expect(loaded[0]).not.toHaveProperty('requested')
    expect(loaded[2]).not.toHaveProperty('requested')
    await expect(store.save(loaded)).resolves.toBeUndefined()
  })
})
