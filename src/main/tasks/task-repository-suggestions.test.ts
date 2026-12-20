import { describe, expect, it } from 'vitest'
import type { GhRun } from '../git/review'
import { type Listing, NO_LISTING, stillSignedIn, withPage } from './task-repository-suggestions'

const ADA = { host: 'github.com', login: 'ada' }
const CREDENTIAL = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'

const page = (
  names: (string | null)[],
  extra: { login?: string; next?: unknown; errors?: unknown[] } = {}
): GhRun => ({
  exitCode: extra.errors ? 1 : 0,
  stdout: JSON.stringify({
    data: {
      viewer: {
        login: extra.login ?? 'ada',
        repositories: {
          pageInfo: { hasNextPage: 'next' in extra, endCursor: extra.next ?? null },
          nodes: names.map((name) => (name === null ? null : { nameWithOwner: name }))
        }
      }
    },
    ...(extra.errors ? { errors: extra.errors } : {})
  }),
  stderr: '',
  timedOut: false
})
const failed = (stderr: string, rest: Partial<GhRun> = {}): GhRun => ({
  exitCode: 1,
  stdout: '',
  stderr,
  timedOut: false,
  ...rest
})
const listing = (runs: GhRun[], account = ADA): Listing =>
  runs.reduce((before, run) => withPage(before, run, account), NO_LISTING)
const names = (list: Listing) => [...list.names.values()]

describe('withPage', () => {
  it('lists pages in order, each repository once, up to the last', () => {
    const first = listing([page(['ada/site', 'Acme/App'], { next: 'Y3Vyc29yOjEwMA==' })])
    expect(first.next).toBe('Y3Vyc29yOjEwMA==')
    const whole = withPage(first, page(['acme/app', 'acme/api']), ADA)
    expect(names(whole)).toEqual(['ada/site', 'Acme/App', 'acme/api'])
    expect(whole).toMatchObject({ next: null, more: false, partial: false, problem: null })
    const tenant = { host: 'acme.ghe.com', login: 'ada' }
    expect(names(listing([page(['acme/app'])], tenant))).toEqual(['acme.ghe.com/acme/app'])
    // None is a whole answer too.
    expect(listing([page([])])).toMatchObject({ more: false, partial: false, problem: null })
  })

  it('stops after three pages, saying there are more', () => {
    const three = listing([
      page(['a/a'], { next: 'a' }),
      page(['a/b'], { next: 'b' }),
      page(['a/c'], { next: 'c' })
    ])
    expect(three).toMatchObject({ next: null, more: true, problem: null })
    expect(names(three)).toHaveLength(3)
  })

  it('never passes on a cursor it can’t trust or has followed, nor calls the list whole then', () => {
    const before = listing([page(['a/a'], { next: 'a' })])
    for (const next of [CREDENTIAL, '', ' ', null, 7, 'a'.repeat(10_000), 'a'])
      expect(withPage(before, page(['a/b'], { next }), ADA)).toMatchObject({
        next: null,
        more: true,
        problem: 'GitHub’s list of github.com broke off.'
      })
    // Nor one that leads on without anything new.
    expect(withPage(before, page(['a/a'], { next: 'b' }), ADA)).toMatchObject({
      next: null,
      more: true
    })
  })

  it('doesn’t call the list whole after a last page that brought nothing new', () => {
    const before = listing([page(['ada/tool'], { next: 'aaa' })])
    for (const last of [page(['ada/tool']), page(['ADA/Tool']), page([])]) {
      const ended = withPage(before, last, ADA)
      expect(names(ended)).toEqual(['ada/tool'])
      expect(ended).toMatchObject({
        next: null,
        more: true,
        problem: 'GitHub’s list of github.com broke off.'
      })
    }
  })

  it('says a page is partial when GitHub held repositories back or a name can’t be shown', () => {
    const saml = [{ type: 'FORBIDDEN', path: ['viewer', 'repositories', 'nodes', 1] }]
    const held = listing([page(['ada/site', null], { errors: saml })])
    expect(names(held)).toEqual(['ada/site'])
    expect(held.partial).toBe(true)
    expect(listing([page([`ada/${CREDENTIAL}`])])).toMatchObject({ partial: true })
  })

  it('keeps the names read before only for a passing failure', () => {
    const before = listing([page(['ada/secret'], { next: 'a' })])
    for (const run of [
      failed('', { timedOut: true }),
      failed('gh: HTTP 503'),
      failed('gh: Too Many Requests (HTTP 429)'),
      failed('dial tcp: lookup example.invalid: no such host')
    ]) {
      const kept = withPage(before, run, ADA)
      expect(names(kept)).toEqual(['ada/secret'])
      expect(kept).toMatchObject({ next: null, more: true })
      expect(kept.problem).not.toBeNull()
    }
    for (const run of [
      failed('', { exitCode: 4 }),
      failed('gh: Bad credentials (HTTP 401)'),
      failed('gh: something else'),
      page(['lin/app'], { login: 'lin' }),
      page(['lin/app'], { login: CREDENTIAL }),
      page(['ada/app'], { errors: [{ message: 'Something went wrong' }] }),
      page(['ada/app'], { errors: [{ path: ['viewer', 'login'] }] }),
      page(Array.from({ length: 101 }, (_unused, index) => `ada/app-${index}`)),
      { ...page(['ada/app']), exitCode: 1 },
      { ...page(['ada/app']), stdout: 'HTTP' }
    ]) {
      const dropped = withPage(before, run, ADA)
      expect(names(dropped)).toEqual([])
      expect(dropped).toMatchObject({ next: null, more: false })
      expect(dropped.problem).not.toBeNull()
    }
  })
})

const list = (host: string, login: string) => ({
  host,
  login,
  repositories: ['acme/app'],
  more: true,
  partial: true,
  problem: null
})

describe('stillSignedIn', () => {
  it('drops the names of an account gh no longer confirms once all were read', () => {
    const tenant = list('acme.ghe.com', 'ada_acme')
    expect(
      stillSignedIn(
        [list('github.com', 'ada'), tenant],
        [
          { host: 'github.com', login: 'lin' },
          { host: 'acme.ghe.com', login: 'ada_acme' }
        ]
      )
    ).toEqual([
      {
        host: 'github.com',
        login: 'ada',
        repositories: [],
        more: false,
        partial: false,
        problem: 'The signed-in gh account on github.com changed.'
      },
      tenant
    ])
  })
})
