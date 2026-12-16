import { AsyncLocalStorage } from 'node:async_hooks'
import type { Settings } from '../../shared/settings-api'

/** A part of the app Settings can turn off on its own, with everything main does for it. */
export type Feature = 'tasks' | 'github'

const SWITCHES = { tasks: 'tasks.enabled', github: 'github.enabled' } as const

const NAMES: Record<Feature, string> = { tasks: 'Tasks', github: 'GitHub' }

export const featureOn = (values: Settings, feature: Feature): boolean => values[SWITCHES[feature]]

/** Work refused, or stopped, because its feature is turned off in Settings. */
export class FeatureOff extends Error {
  constructor(feature: Feature) {
    super(`${NAMES[feature]} is turned off in Settings.`)
  }
}

/**
 * How many times each feature was turned off: work begun before the latest time is over, even
 * once the feature is back on.
 */
class FeatureRevisions {
  #on: Record<Feature, boolean | null> = { tasks: null, github: null }
  #revision: Record<Feature, number> = { tasks: 0, github: 0 }

  revision(feature: Feature): number {
    return this.#revision[feature]
  }

  /** Takes Settings as they are now; returns the features they turned off since the last ones. */
  saw(values: Settings): Feature[] {
    return (['tasks', 'github'] as const).filter((feature) => {
      const on = featureOn(values, feature)
      const was = this.#on[feature]
      this.#on[feature] = on
      if (was !== true || on) return false
      this.#revision[feature]++
      return true
    })
  }
}

export const featureRevisions = new FeatureRevisions()

type Ticket = { feature: Feature; revision: number }

const running = new AsyncLocalStorage<Ticket>()

/** Runs `work` for the feature as it is now: {@link featureBoundary} inside it stops once it is turned off. */
export function runForFeature<T>(feature: Feature, work: () => Promise<T>): Promise<T> {
  return running.run({ feature, revision: featureRevisions.revision(feature) }, work)
}

/** Whether the work under way may go on: always, outside any feature's work. */
function featureCurrent(): boolean {
  const ticket = running.getStore()
  return ticket === undefined || featureRevisions.revision(ticket.feature) === ticket.revision
}

/**
 * Stops the work under way, before its next read or write, when its feature was turned off since
 * it began; work outside any feature's goes on.
 */
export function featureBoundary(): void {
  const ticket = running.getStore()
  if (ticket !== undefined && !featureCurrent()) throw new FeatureOff(ticket.feature)
}

/**
 * Names the feature run the work under way belongs to: work under way is joined only by work of the
 * same run, never by work begun after the feature was turned off and on again.
 */
export function featureRun(): string {
  const ticket = running.getStore()
  return ticket === undefined ? '' : `${ticket.feature} ${ticket.revision}`
}

/** The work under way, keyed `${featureRun()} …`, of the run the caller belongs to: none of an earlier one. */
export function ofThisRun<T>(underway: ReadonlyMap<string, T>): T[] {
  const prefix = `${featureRun()} `
  return [...underway].flatMap(([key, work]) => (key.startsWith(prefix) ? [work] : []))
}
