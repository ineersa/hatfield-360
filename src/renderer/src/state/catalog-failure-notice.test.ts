import { expect, test } from 'vitest'
import { useNotificationStore } from './notification-store'
import { reportCatalogFailures } from './catalog-failure-notice'

const bodies = (): (string | undefined)[] =>
  useNotificationStore.getState().notifications.map(({ body }) => body)

test('a catalog failure is notified once while it stays the same, and its toast closes once it clears', () => {
  const failure = 'Hatfield: could not read the app catalog (exit 255: Invalid key).'
  reportCatalogFailures([failure])
  reportCatalogFailures([failure])
  // The same catalog failing the same way with a different printed reason isn't a new failure.
  reportCatalogFailures([
    'Hatfield: could not read the app catalog (exit 255: locked by pid 4321).'
  ])
  expect(bodies()).toEqual([failure])
  expect(useNotificationStore.getState().toasts).toHaveLength(1)

  const other = 'Claude: could not read the session catalog.'
  reportCatalogFailures([failure, other])
  expect(bodies()).toEqual([`${failure}\n${other}`, failure])

  reportCatalogFailures([])
  expect(useNotificationStore.getState().toasts).toEqual([])
  expect(bodies()).toHaveLength(2)
  reportCatalogFailures([failure])
  expect(bodies()).toHaveLength(3)
})
