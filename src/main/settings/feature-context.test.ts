import { expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/settings-api'
import {
  featureBoundary,
  featureRevisions,
  featureRun,
  ofThisRun,
  runForFeature
} from './feature-context'

it('stops work begun before its feature was turned off, even once it is back on, and only that feature’s', async () => {
  const on = DEFAULT_SETTINGS
  featureRevisions.saw(on)
  let release: (() => void) | undefined
  const paused = new Promise<void>((resolve) => (release = resolve))
  const work = async (): Promise<string> => {
    await paused
    featureBoundary()
    return featureRun()
  }
  const before = runForFeature('github', work)
  const tasks = runForFeature('tasks', work)
  const run = await runForFeature('github', () => Promise.resolve(featureRun()))

  expect(featureRevisions.saw({ ...on, 'github.enabled': false })).toEqual(['github'])
  expect(featureRevisions.saw({ ...on, 'github.enabled': false })).toEqual([])
  expect(featureRevisions.saw(on)).toEqual([])
  release?.()

  await expect(before).rejects.toThrow('GitHub is turned off in Settings.')
  await expect(tasks).resolves.toBe('tasks 0')
  // Work begun after it is back on joins nothing begun before.
  await expect(runForFeature('github', work)).resolves.not.toBe(run)
  // Work outside any feature's never stops.
  expect(() => featureBoundary()).not.toThrow()
})

it('waits only on work under way of its own run, never on work begun before an off and on', async () => {
  const on = DEFAULT_SETTINGS
  featureRevisions.saw(on)
  const underway = new Map<string, string>()
  await runForFeature('github', () =>
    Promise.resolve(underway.set(`${featureRun()} acme`, 'before'))
  )
  featureRevisions.saw({ ...on, 'github.enabled': false })
  featureRevisions.saw(on)
  const seen = await runForFeature('github', () => {
    underway.set(`${featureRun()} acme`, 'after')
    return Promise.resolve(ofThisRun(underway))
  })
  expect(seen).toEqual(['after'])
})
