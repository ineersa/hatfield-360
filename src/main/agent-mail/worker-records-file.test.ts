import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
    const chosen = { ...otter, name: 'newt-664', model: 'haiku', reasoning: 'low' }
    await records.save([otter, chosen])
    expect(await workerRecordsFile(() => path).load()).toEqual([otter, chosen])
  })

  it('holds nothing when the file is missing or is not JSON', async () => {
    const path = await file()
    expect(await workerRecordsFile(() => path).load()).toEqual([])
    await writeFile(path, '{ not json')
    expect(await workerRecordsFile(() => path).load()).toEqual([])
  })

  it('drops entries that are not complete records', async () => {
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
    expect(await workerRecordsFile(() => path).load()).toEqual([otter])
  })
})
