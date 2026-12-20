import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/settings-api'
import { featureRevisions } from '../settings/feature-context'
import { keepLaunchesOf, launchCurrent, prepareLaunch, takeLaunch } from './agent-launch-tickets'
import { trackingChanged } from './repository-tracking'

const ada = { host: 'github.com', login: 'ada' }
const choice = {
  account: ada,
  source: { item: 'github.com/ada/tool#7' },
  subject: { kind: 'issue' as const, host: 'github.com', repository: 'ada/tool', number: 7 },
  own: true,
  provider: 'claude' as const,
  sandbox: undefined,
  generation: 1,
  project: '/w/tool',
  cwd: '/w/tool'
}

function prepared() {
  const window = {}
  const launch = takeLaunch(window, prepareLaunch(window, choice), 'claude')
  if (launch === null) throw new Error('not prepared')
  return launch
}

describe('prepared launches', () => {
  it('start once, only in the window and for the agent they were chosen for', () => {
    const window = {}
    const id = prepareLaunch(window, choice)
    expect(takeLaunch({}, id, 'claude')).toBeNull()
    expect(takeLaunch(window, id, 'hatfield')).toBeNull()
    expect(takeLaunch(window, id, 'claude')).toMatchObject({ subject: { number: 7 }, own: true })
    expect(takeLaunch(window, id, 'claude')).toBeNull()
  })

  it('go with their account, even when it signs in again', () => {
    const window = {}
    const id = prepareLaunch(window, choice)
    keepLaunchesOf([ada])
    keepLaunchesOf([{ host: 'github.com', login: 'grace' }])
    keepLaunchesOf([ada])
    expect(takeLaunch(window, id, 'claude')).toBeNull()
  })

  it('end once their repository’s tracking changes, not another’s', async () => {
    const launch = prepared()
    await trackingChanged(ada, 'ada/other')
    expect(launchCurrent(launch)).toBe(true)
    await trackingChanged(ada, 'Ada/Tool')
    expect(launchCurrent(launch)).toBe(false)
    expect(launchCurrent(prepared())).toBe(true)
  })

  it('end once GitHub is turned off, even when it is back on', () => {
    featureRevisions.saw({ ...DEFAULT_SETTINGS, 'github.enabled': true })
    const launch = prepared()
    expect(launchCurrent(launch)).toBe(true)
    featureRevisions.saw({ ...DEFAULT_SETTINGS, 'github.enabled': false })
    featureRevisions.saw({ ...DEFAULT_SETTINGS, 'github.enabled': true })
    expect(launchCurrent(launch)).toBe(false)
  })
})
