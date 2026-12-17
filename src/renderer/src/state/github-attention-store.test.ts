import { describe, expect, it } from 'vitest'
import type { AttentionSource } from '../../../shared/github-attention-api'
import type { RepositoryHealthSource } from '../../../shared/repository-health-api'
import {
  attentionRefresh,
  showsOrdinaryQueue,
  useGitHubAttentionStore
} from './github-attention-store'

const store = useGitHubAttentionStore.getState
const sample = { kind: 'repository', repository: 'github.com/example/sample' } as const

describe('the GitHub view’s scope across openings', () => {
  it('keeps a repository between destinations but never names it in a later opening', () => {
    store().open()
    store().setScope(sample)
    store().setDestination('repositories')
    store().setDestination('attention')
    expect(store().scope).toEqual(sample)
    // Reopened before anything is read, or with a read that fails: nothing confirms it.
    store().close()
    store().open()
    expect(store().scope).toEqual({ kind: 'all' })
  })

  it('keeps All tracked or the current workspace from one opening to the next', () => {
    store().open()
    store().setScope({ kind: 'workspace' })
    store().close()
    store().open()
    expect(store().scope).toEqual({ kind: 'workspace' })
  })
})

// Opened afresh with nothing of Created by me: closing then has nothing to tell main to forget.
const opened = (): void => {
  useGitHubAttentionStore.setState({ issues: 'incoming', authored: {}, authoredChecking: false })
  store().open()
}

describe('Refresh while Created by me shows', () => {
  const account = { host: 'github.com', login: 'example' }
  const reading = { example: { account, listing: null, reading: true, problem: null } }
  const ownIssues = { filter: 'issues', security: false, issues: 'authored', view: null } as const

  it('says the same in the header and the side panel from the account check to the last listing', () => {
    opened()
    useGitHubAttentionStore.setState({ ...ownIssues, authored: {}, authoredChecking: true })
    expect(attentionRefresh(store())).toMatchObject({
      busy: true,
      status: 'Checking your GitHub account…'
    })
    useGitHubAttentionStore.setState({ authoredChecking: false, authored: reading })
    expect(attentionRefresh(store())).toMatchObject({ busy: true, status: 'Reading your issues…' })
    useGitHubAttentionStore.setState({
      authored: { example: { ...reading.example, reading: false } }
    })
    expect(attentionRefresh(store()).busy).toBe(false)
    // The other views keep their own: only a refresh of the queue is theirs.
    useGitHubAttentionStore.setState({
      issues: 'incoming',
      refreshing: false,
      authoredChecking: true
    })
    expect(attentionRefresh(store())).toMatchObject({ busy: false, status: 'Reading GitHub…' })
  })

  it('starts no second refresh while one reads, and a state switch ends the check it overtook', async () => {
    opened()
    useGitHubAttentionStore.setState({ ...ownIssues, authored: reading, authoredChecking: false })
    // Refused before asking anything: the listing under way stays, and nothing new starts.
    await store().refreshAuthored()
    expect(store().authored).toEqual(reading)
    expect(store().authoredChecking).toBe(false)
    useGitHubAttentionStore.setState({ authored: {}, authoredChecking: true })
    await store().refreshAuthored()
    expect(store().authoredChecking).toBe(true)
    // Closed issues list on their own: the busy state isn't left behind by the earlier check.
    store().setAuthoredState('closed')
    expect(attentionRefresh(store()).busy).toBe(false)
    store().setAuthoredState('open')
  })
})

const source = (account: { host: string; login: string }): AttentionSource => ({
  account,
  syncedAt: null,
  problem: null,
  total: 0,
  items: [],
  incoming: {
    syncedAt: null,
    problem: null,
    owned: [],
    ownedTotal: 0,
    stopped: [],
    repositories: []
  },
  triage: {},
  visibility: { status: 'ready', ignored: [], hidden: [] }
})
const health = (account: { host: string; login: string }): RepositoryHealthSource => ({
  account,
  syncedAt: null,
  problem: null,
  entries: [],
  unread: 0
})

describe('the repository Manage repositories was opened for', () => {
  const ada = { host: 'github.com', login: 'ada' }
  const lin = { host: 'github.com', login: 'lin' }
  const both = (): void => {
    opened()
    useGitHubAttentionStore.setState({
      view: { status: 'ready', sources: [source(ada), source(lin)], workspaceRepositories: [] }
    })
    store().setManaging(true, { account: ada, repository: 'ada/private-tool' })
  }

  it('stays while its account is still confirmed, another account gone', () => {
    both()
    store().reconcile({ status: 'ready', sources: [health(ada)] })
    expect(store().manageTarget).toEqual({ account: ada, repository: 'ada/private-tool' })
    store().close()
  })

  it('is forgotten with its account, so a returning one isn’t searched for it', () => {
    both()
    store().reconcile({ status: 'ready', sources: [health(lin)] })
    expect(store().managing).toBe(true)
    expect(store().manageTarget).toBeNull()
    both()
    store().reconcile({ status: 'signed-out' })
    expect(store().manageTarget).toBeNull()
    store().close()
  })
})

describe('where Ignore, Hide and Ignored and hidden are offered', () => {
  const ordinary = {
    destination: 'attention',
    filter: 'all',
    security: false,
    issues: 'incoming',
    managing: false
  } as const

  it('is the ordinary queue only: not Repositories, Security, Created by me or Manage over it', () => {
    expect(showsOrdinaryQueue(ordinary)).toBe(true)
    expect(showsOrdinaryQueue({ ...ordinary, filter: 'issues' })).toBe(true)
    for (const elsewhere of [
      { ...ordinary, destination: 'repositories' },
      { ...ordinary, security: true },
      { ...ordinary, filter: 'issues', issues: 'authored' },
      { ...ordinary, managing: true }
    ] as const)
      expect(showsOrdinaryQueue(elsewhere)).toBe(false)
  })

  it('follows the store as Security and Manage open and close', () => {
    store().open()
    store().setDestination('attention')
    expect(showsOrdinaryQueue(store())).toBe(true)
    store().setSecurity()
    expect(showsOrdinaryQueue(store())).toBe(false)
    store().setFilter('all')
    expect(showsOrdinaryQueue(store())).toBe(true)
    store().setManaging(true)
    expect(showsOrdinaryQueue(store())).toBe(false)
    store().setManaging(false)
    expect(showsOrdinaryQueue(store())).toBe(true)
    store().close()
  })
})
