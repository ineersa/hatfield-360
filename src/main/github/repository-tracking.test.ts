import { describe, expect, it } from 'vitest'
import type { OwnedRepository } from '../../shared/github-attention-api'
import {
  changedSince,
  changedTracking,
  NO_TRACKING,
  onTrackingChanged,
  pinsOf,
  STOPPED_LIMIT,
  trackableName,
  TRACKED_LIMIT,
  trackedRepositories,
  trackingChanged,
  trackingOf,
  trackingTicket
} from './repository-tracking'

const owned = (repository: string): OwnedRepository => ({
  repository,
  id: null,
  fork: false,
  archived: false,
  issuesEnabled: true,
  openIssues: 1
})

const TOKEN = `acme/ghp_${'x'.repeat(36)}`

describe('trackingOf', () => {
  it('turns the pins of a file from before tracking into tracked repositories, each once', () => {
    expect(
      trackingOf({
        pins: [
          { repository: 'acme/widgets', field: 'Workflow' },
          { repository: 'Acme/Widgets', field: null },
          { repository: 'acme/gears' },
          // Dropped on its own, as the GitHub view always dropped it.
          { repository: TOKEN, field: null },
          { repository: 'acme/odd', field: ' Status' },
          { repository: 'acme/..', field: null }
        ]
      })
    ).toEqual({ tracked: ['acme/widgets', 'acme/gears'], stopped: [] })
    expect(trackingOf({})).toEqual(NO_TRACKING)
  })

  it('never reads pins again once tracking is saved, and refuses tracking not as written', () => {
    const pins = [{ repository: 'acme/old', field: 'Workflow' }]
    expect(trackingOf({ pins, tracked: [], stopped: ['acme/widgets'] })).toEqual({
      tracked: [],
      stopped: ['acme/widgets']
    })
    for (const damaged of [
      { tracked: [] },
      { stopped: [] },
      { tracked: 'acme/widgets', stopped: [] },
      { tracked: [], stopped: ['acme/widgets', 'ACME/widgets'] },
      { tracked: [TOKEN], stopped: [] },
      { tracked: [], stopped: ['acme/.'] },
      { tracked: [], stopped: [7] },
      { tracked: Array.from({ length: TRACKED_LIMIT + 1 }, (_, i) => `acme/r${i}`), stopped: [] },
      { tracked: [], stopped: Array.from({ length: STOPPED_LIMIT + 1 }, (_, i) => `acme/r${i}`) },
      // Pins not in the form the GitHub view wrote could hide one.
      { pins: 'acme/widgets' },
      { pins: [{ field: 'Workflow' }] },
      { pins: [null] }
    ])
      expect(trackingOf(damaged)).toBeNull()
  })

  it('takes owner/repo names only: no dot segments, nothing shaped like a credential', () => {
    expect(trackableName('acme/widgets')).toBe(true)
    for (const name of ['acme', 'acme/widgets/x', '../acme', 'acme/..', TOKEN, 7])
      expect(trackableName(name)).toBe(false)
    expect(pinsOf([{ repository: 'acme/widgets', field: 'Workflow' }, 'acme/gears'])).toEqual([
      { repository: 'acme/widgets', field: 'Workflow' }
    ])
  })
})

describe('trackedRepositories', () => {
  it('reads owned ones, then those tracked besides, each once, none stopped', () => {
    expect(
      trackedRepositories([owned('ada/tool'), owned('ada/old'), owned('acme/widgets')], {
        tracked: ['ACME/widgets', 'acme/gears', 'acme/upstream'],
        stopped: ['ADA/old', 'acme/upstream']
      })
    ).toEqual([
      { repository: 'ada/tool', reason: 'owned' },
      { repository: 'acme/widgets', reason: 'owned' },
      { repository: 'acme/gears', reason: 'tracked' }
    ])
  })
})

describe('changedTracking', () => {
  const mine = [owned('ada/tool')]

  it('stops only what is read now, and an opt-out outlasts rediscovery', () => {
    const stopped = changedTracking(NO_TRACKING, mine, 'Ada/Tool', 'stop')
    expect(stopped).toEqual({ tracked: [], stopped: ['Ada/Tool'] })
    if ('refused' in stopped) return
    expect(trackedRepositories(mine, stopped)).toEqual([])
    expect(changedTracking(stopped, mine, 'ada/tool', 'stop')).toEqual({
      refused: 'It isn’t tracked now.'
    })
    expect(changedTracking(NO_TRACKING, mine, 'acme/never', 'stop')).toEqual({
      refused: 'It isn’t tracked now.'
    })
    // A repository tracked besides leaves its slot as it stops.
    expect(
      changedTracking({ tracked: ['acme/gears'], stopped: [] }, mine, 'acme/gears', 'stop')
    ).toEqual({ tracked: [], stopped: ['acme/gears'] })
  })

  it('restores only what was stopped: an owned one takes no tracked slot', () => {
    const full = Array.from({ length: TRACKED_LIMIT }, (_, i) => `acme/r${i}`)
    expect(
      changedTracking({ tracked: full, stopped: ['ada/tool'] }, mine, 'ada/tool', 'restore')
    ).toEqual({ tracked: full, stopped: [] })
    expect(
      changedTracking({ tracked: full, stopped: ['acme/gears'] }, mine, 'acme/gears', 'restore')
    ).toEqual({
      refused: `At most ${TRACKED_LIMIT} repositories you don’t own can be tracked: stop one first.`
    })
    expect(
      changedTracking({ tracked: [], stopped: ['acme/gears'] }, mine, 'acme/gears', 'restore')
    ).toEqual({ tracked: ['acme/gears'], stopped: [] })
    expect(changedTracking(NO_TRACKING, mine, 'acme/gears', 'restore')).toEqual({
      refused: 'It isn’t stopped now.'
    })
  })

  it('tracks a typed name only when it is neither read nor stopped', () => {
    expect(changedTracking(NO_TRACKING, mine, 'acme/gears', 'track')).toEqual({
      tracked: ['acme/gears'],
      stopped: []
    })
    expect(changedTracking(NO_TRACKING, mine, 'ADA/tool', 'track')).toEqual({
      refused: 'It is tracked already.'
    })
    expect(
      changedTracking({ tracked: [], stopped: ['acme/gears'] }, mine, 'Acme/Gears', 'track')
    ).toEqual({ refused: 'Tracking was stopped for it: restore it under Stopped.' })
  })

  it('never drops an earlier opt-out to make room for another', () => {
    const many = Array.from({ length: STOPPED_LIMIT }, (_, i) => `acme/r${i}`)
    expect(changedTracking({ tracked: [], stopped: many }, mine, 'ada/tool', 'stop')).toEqual({
      refused: `At most ${STOPPED_LIMIT} repositories can be stopped: restore one first.`
    })
  })
})

describe('tracking revisions', () => {
  it('tells a read under way that a repository was stopped and restored meanwhile, and has caches forget it at each change', async () => {
    const account = { host: 'github.com', login: 'revision-test' }
    const forgotten: string[] = []
    onTrackingChanged(async (whose, repository) => {
      if (whose.login === account.login) forgotten.push(repository)
    })
    const ticket = trackingTicket(account)
    await trackingChanged(account, 'acme/widgets')
    await trackingChanged(account, 'ACME/widgets')
    expect(changedSince(account, 'acme/Widgets', ticket)).toBe(true)
    expect(changedSince(account, 'acme/gears', ticket)).toBe(false)
    // Another account's reads are told nothing.
    expect(changedSince({ host: 'github.com', login: 'other' }, 'acme/widgets', ticket)).toBe(false)
    // A read started after the change keeps its answer.
    expect(changedSince(account, 'acme/widgets', trackingTicket(account))).toBe(false)
    // Restoring forgets again: nothing read before the stop can come back with it.
    expect(forgotten).toEqual(['acme/widgets', 'ACME/widgets'])
  })
})
