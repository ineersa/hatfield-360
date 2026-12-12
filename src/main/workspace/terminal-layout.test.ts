import { expect, it } from 'vitest'
import { AGENT_PROVIDER_LIST } from '../../shared/agent-api'
import { parseTerminalLayout } from './terminal-layout'

const tab = '11111111-1111-4111-8111-111111111111'
const pane = '22222222-2222-4222-8222-222222222222'

it.each(AGENT_PROVIDER_LIST)('keeps a saved %s pane in the layout', (provider) => {
  const agent = { provider, providerSessionId: null, title: null, project: '/work/app' }
  const layout = {
    tabs: [
      {
        id: tab,
        cwd: '/work/app',
        label: 'app',
        layout: { kind: 'pane', id: pane, cwd: '/work/app', agent },
        activePane: pane
      }
    ],
    activeTabId: tab
  }
  expect(parseTerminalLayout(layout, true)).toEqual(layout)
  expect(parseTerminalLayout(layout, false, true)).toEqual(layout)
})

it("moves a pin saved by a Hatfield session's project to the key of the folder it runs in", () => {
  const agent = { provider: 'hatfield', providerSessionId: '3', title: null, project: '/work/app' }
  const legacy = '["hatfield","3","/work/app"]'
  const layout = parseTerminalLayout({
    tabs: [
      {
        id: tab,
        cwd: '/work/app',
        label: 'app',
        layout: { kind: 'pane', id: pane, cwd: '/work/app/api', agent },
        activePane: pane
      }
    ],
    activeTabId: tab,
    pinned: [legacy],
    muted: [legacy]
  })
  expect(layout?.pinned).toEqual(['["hatfield","3","/work/app/api"]'])
  expect(layout?.muted).toEqual(['["hatfield","3","/work/app/api"]'])
})
