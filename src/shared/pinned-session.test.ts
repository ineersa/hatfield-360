import { describe, expect, it } from 'vitest'
import { pinKey } from './pinned-session'

describe('pinKey', () => {
  it('tells apart Hatfield sessions with the same number in two repositories of one project', () => {
    const outer = pinKey({ provider: 'hatfield', providerSessionId: '3', cwd: '/work/app' })
    const inner = pinKey({ provider: 'hatfield', providerSessionId: '3', cwd: '/work/app/api' })
    expect(outer).toBe('["hatfield","3","/work/app"]')
    expect(inner).toBe('["hatfield","3","/work/app/api"]')
  })
})
