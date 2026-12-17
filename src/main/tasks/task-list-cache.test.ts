import { describe, expect, it } from 'vitest'
import {
  type CachedList,
  type ListConfirmation,
  confirmationKey,
  listUse,
  taskListCache
} from './task-list-cache'

const CONFIRMATION: ListConfirmation = {
  root: '/work/app',
  source: { host: 'github.com', owner: 'Acme', repo: 'App', field: 'Workflow' },
  addedViewer: null,
  viewer: 'ada',
  field: { id: 'IFSS_1', name: 'Workflow', options: [{ id: 'o1', name: 'TODO' }] }
}
const KEY = confirmationKey(CONFIRMATION)
const READ_AT = 1_000_000
const entry: CachedList = { confirmation: KEY, stages: {}, readAt: READ_AT, sequence: 1 }

describe('listUse', () => {
  it('reuses a list of the same confirmation while fresh, then shows it expired to read again', () => {
    expect(listUse(entry, KEY, READ_AT, 'none')).toBe('fresh')
    // Three minutes: 179 999 ms is fresh, 180 000 ms isn't.
    expect(listUse(entry, KEY, READ_AT + 179_999, 'none')).toBe('fresh')
    expect(listUse(entry, KEY, READ_AT + 180_000, 'none')).toBe('expired')
    // A clock gone back can't make a list younger.
    expect(listUse(entry, KEY, READ_AT - 1, 'none')).toBe('expired')
    // The background read takes expired lists from GitHub, never fresh ones.
    expect(listUse(entry, KEY, READ_AT + 180_000, 'expired')).toBe('read')
    expect(listUse(entry, KEY, READ_AT + 1, 'expired')).toBe('fresh')
    // Refresh reads every list.
    expect(listUse(entry, KEY, READ_AT + 1, 'all')).toBe('read')
    expect(listUse(undefined, KEY, READ_AT, 'none')).toBe('read')
  })

  it('reads again when anything confirmed differs: folder, source, pin, account or field', () => {
    for (const changed of [
      { ...CONFIRMATION, root: '/work/other' },
      { ...CONFIRMATION, source: { ...CONFIRMATION.source, field: 'Status' } },
      { ...CONFIRMATION, source: { ...CONFIRMATION.source, host: 'acme.ghe.com' } },
      { ...CONFIRMATION, addedViewer: 'ada' },
      { ...CONFIRMATION, viewer: 'lin' },
      { ...CONFIRMATION, field: { ...CONFIRMATION.field, id: 'IFSS_2' } },
      { ...CONFIRMATION, field: { ...CONFIRMATION.field, options: [] } }
    ])
      expect(listUse(entry, confirmationKey(changed), READ_AT, 'none')).toBe('read')
    // Owner and repository compare without case, as GitHub's names do.
    const recased = { ...CONFIRMATION, source: { ...CONFIRMATION.source, owner: 'acme' } }
    expect(listUse(entry, confirmationKey(recased), READ_AT, 'none')).toBe('fresh')
  })
})

describe('taskListCache', () => {
  const list = { confirmation: KEY, stages: {}, readAt: READ_AT }

  it('keeps the list of the read begun last, whichever answers first', () => {
    const cache = taskListCache()
    const earlier = cache.begin('acme/app')
    const later = cache.begin('acme/app')
    expect(cache.store('acme/app', 'active', later, { ...list, readAt: 2 })).toBe(true)
    expect(cache.store('Acme/App', 'active', earlier, { ...list, readAt: 1 })).toBe(false)
    expect(cache.get('acme/app', 'active')?.readAt).toBe(2)
  })

  it('refuses a read begun before its repository was dropped, and drops both lists', () => {
    const cache = taskListCache()
    expect(cache.store('acme/app', 'done', cache.begin('acme/app'), list)).toBe(true)
    const underway = cache.begin('acme/app')
    cache.drop('acme/app')
    expect(cache.get('acme/app', 'done')).toBe(undefined)
    expect(cache.store('acme/app', 'active', underway, list)).toBe(false)
    expect(cache.store('acme/app', 'active', cache.begin('acme/app'), list)).toBe(true)
  })

  it('moves a dropped repository to a new epoch, so no read under way serves later reads', () => {
    const cache = taskListCache()
    const before = cache.epoch('acme/app')
    cache.drop('Acme/App')
    expect(cache.epoch('acme/app')).toBe(before + 1)
    expect(cache.epoch('acme/other')).toBe(0)
  })

  it('drops the lists of repositories nothing names any more', () => {
    const cache = taskListCache()
    cache.store('acme/app', 'active', cache.begin('acme/app'), list)
    cache.store('acme/gone', 'done', cache.begin('acme/gone'), list)
    const underway = cache.begin('acme/gone')
    cache.keepRepositories(['Acme/App'])
    expect(cache.get('acme/app', 'active')).toBeDefined()
    expect(cache.get('acme/gone', 'done')).toBe(undefined)
    expect(cache.store('acme/gone', 'done', underway, list)).toBe(false)
  })

  it('drops every list on clear, and every read under way, whatever epoch its repository was at', () => {
    const cache = taskListCache()
    cache.drop('acme/dropped')
    cache.store('acme/app', 'active', cache.begin('acme/app'), list)
    const dropped = cache.begin('acme/dropped')
    const unseen = cache.begin('acme/unseen')
    cache.clear()
    cache.drop('acme/unseen')
    expect(cache.get('acme/app', 'active')).toBe(undefined)
    expect(cache.store('acme/dropped', 'active', dropped, list)).toBe(false)
    expect(cache.store('acme/unseen', 'active', unseen, list)).toBe(false)
    expect(cache.store('acme/app', 'active', cache.begin('acme/app'), list)).toBe(true)
  })

  it('drops lists of another confirmation, and the reads under way for it', () => {
    const cache = taskListCache()
    cache.store('acme/app', 'active', cache.begin('acme/app'), list)
    cache.keepOnly('acme/app', KEY)
    expect(cache.get('acme/app', 'active')).toBeDefined()
    const underway = cache.begin('acme/app')
    cache.keepOnly('acme/app', confirmationKey({ ...CONFIRMATION, viewer: 'lin' }))
    expect(cache.get('acme/app', 'active')).toBe(undefined)
    expect(cache.store('acme/app', 'active', underway, list)).toBe(false)
  })
})
