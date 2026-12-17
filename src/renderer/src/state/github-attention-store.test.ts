import { describe, expect, it } from 'vitest'
import { useGitHubAttentionStore } from './github-attention-store'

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
