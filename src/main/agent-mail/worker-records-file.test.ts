import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { workerRecordsFile } from './worker-records-file'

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

  it('returns what was saved', async () => {
    const path = await file()
    const records = workerRecordsFile(() => path)
    await records.save([otter])
    expect(await workerRecordsFile(() => path).load()).toEqual([otter])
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
})
