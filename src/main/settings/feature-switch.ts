import type { Settings } from '../../shared/settings-api'
import {
  type Feature,
  featureBoundary,
  FeatureOff,
  featureOn,
  featureRevisions,
  runForFeature
} from './feature-context'
import { settingsStore } from './settings-store'

const offListeners: Record<Feature, Set<() => void>> = { tasks: new Set(), github: new Set() }

/** A feature turned off ends its work under way, and what it kept for its requests goes. */
function saw(values: Settings): void {
  for (const feature of featureRevisions.saw(values))
    for (const listener of offListeners[feature]) listener()
}

/** Follows Settings from now on; call before any request can come. */
export function followFeatureSwitches(): void {
  settingsStore.onChange(({ values }) => saw(values))
}

/** Runs `listener` whenever Settings turn the feature off. */
export function onFeatureOff(feature: Feature, listener: () => void): void {
  offListeners[feature].add(listener)
}

/**
 * Runs a request for the feature: refused while it is off, before anything is read or started. One
 * the feature was turned off under is refused too, even when it is back on by its end.
 */
export async function whileFeatureOn<T>(feature: Feature, work: () => Promise<T>): Promise<T> {
  // Unreadable, nothing says the feature is on; the read's own error could quote the file's path.
  const { values } = await settingsStore.view().catch(() => {
    throw new Error('Settings couldn’t be read, so nothing was read or started.')
  })
  saw(values)
  if (!featureOn(values, feature)) throw new FeatureOff(feature)
  return runForFeature(feature, async () => {
    let answer: T
    try {
      answer = await work()
    } catch (error) {
      featureBoundary()
      throw error
    }
    featureBoundary()
    return answer
  })
}
