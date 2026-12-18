import { describe, expect, it } from 'vitest'
import type { PublishedRelease } from '../../shared/release-history-api'
import {
  listingAfter,
  NOTES_QUERY,
  type ReleaseListing,
  releaseNotes,
  RELEASES_QUERY,
  type ReleasesPage,
  releasesPage
} from './release-history'

const ACCOUNT = { host: 'github.com', login: 'ada' }
const READ = { account: ACCOUNT, repository: 'ada/tool', repositoryId: null }

/** A release as GitHub lists it. */
const node = (tag: string, changes: Record<string, unknown> = {}) => ({
  databaseId: 100,
  tagName: tag,
  name: `Release ${tag}`,
  isDraft: false,
  isPrerelease: false,
  publishedAt: '2026-12-01T10:00:00Z',
  url: `https://github.com/ada/tool/releases/tag/${tag}`,
  ...changes
})

/** GitHub's answer to the releases query, as gh prints it. */
function answer({
  nodes = [],
  next = null,
  repository = {},
  viewer = 'ada',
  errors
}: {
  nodes?: unknown[]
  next?: string | null
  repository?: Record<string, unknown> | null
  viewer?: string
  errors?: unknown[]
}): string {
  return JSON.stringify({
    errors,
    data: {
      viewer: { login: viewer },
      repository:
        repository === null
          ? null
          : {
              databaseId: 42,
              nameWithOwner: 'ada/tool',
              isArchived: false,
              releases: {
                pageInfo: { hasNextPage: next !== null, endCursor: next === null ? null : next },
                nodes
              },
              ...repository
            }
    }
  })
}

/** A listed release, by tag, ID and when it was published. */
const at = (tag: string, id: number, publishedAt: string) =>
  node(tag, { databaseId: id, publishedAt })

const page = (options: Parameters<typeof answer>[0]) => {
  const read = releasesPage(answer(options), READ)
  if ('refused' in read) throw new Error(read.refused)
  return read
}

/** The listing after one more page, which must still hold. */
const after = (listing: ReleaseListing | null, read: ReleasesPage): ReleaseListing => {
  const next = listingAfter(listing, read)
  if (next === 'changed') throw new Error('changed')
  return next
}

/** Not a secret: stands where a signing value would be. */
const MARKER = 'FICTIONAL_MARKER_X'
/** Signed links whose paths and hosts end the old link match early, or that have no scheme. */
const SIGNED_LINKS = [
  `[file](https://example.invalid/Build_(Linux).zip?expires=123&hmac=${MARKER})`,
  `[file](https://[::1]/path?expires=123&hmac=${MARKER})`,
  `[file](//example.invalid/path?expires=123&hmac=${MARKER})`,
  `[file](//demo:${MARKER}@example.invalid/path?expires=123)`
]

describe('release queries', () => {
  it('list releases without their notes, assets or authors, and read notes as written only by tag', () => {
    expect(RELEASES_QUERY).not.toMatch(/description|asset|author/i)
    expect(NOTES_QUERY).toContain('release(tagName:$tag)')
    expect(NOTES_QUERY).not.toMatch(/descriptionHTML|asset|author/i)
  })
})

describe('releasesPage', () => {
  it('keeps published releases with their ID and prerelease status, linking only the expected page', () => {
    expect(
      page({
        nodes: [
          node('v2.0.0-rc.1', { databaseId: 3, isPrerelease: true }),
          node('v1.0.0', {
            databaseId: 2,
            url: 'https://evil.example/ada/tool/releases/tag/v1.0.0'
          })
        ],
        next: 'Y3Vyc29yOjI='
      })
    ).toEqual({
      repositoryId: 42,
      releases: [
        {
          id: 3,
          tag: 'v2.0.0-rc.1',
          name: 'Release v2.0.0-rc.1',
          publishedAt: '2026-12-01T10:00:00.000Z',
          url: 'https://github.com/ada/tool/releases/tag/v2.0.0-rc.1',
          prerelease: true
        },
        {
          id: 2,
          tag: 'v1.0.0',
          name: 'Release v1.0.0',
          publishedAt: '2026-12-01T10:00:00.000Z',
          url: null,
          prerelease: false
        }
      ],
      unreadable: 0,
      withheld: [],
      next: { kind: 'cursor', cursor: 'Y3Vyc29yOjI=' }
    })
  })

  it('skips drafts and undated releases without counting them, and counts malformed published ones', () => {
    const read = page({
      nodes: [
        node('v3.0.0', { isDraft: true, name: 'Secret plans' }),
        node('v2.1.0', { publishedAt: null }),
        node('v1/../../settings', { databaseId: 7 }),
        node('v1.1.0', { databaseId: 0 }),
        node('v1.0.0', { databaseId: 5 })
      ]
    })
    expect(read.releases.map((each) => each.tag)).toEqual(['v1.0.0'])
    expect(read.unreadable).toBe(2)
    expect(read.next).toEqual({ kind: 'end' })
  })

  it('takes the query out of signed links in release names', () => {
    for (const link of SIGNED_LINKS)
      expect(page({ nodes: [node('v1.0.0', { name: link })] }).releases[0]?.name).not.toContain(
        MARKER
      )
  })

  it('redacts credentials in release names', () => {
    const [release] = page({
      nodes: [node('v1.0.0', { name: 'Rotate GH_TOKEN=abc123secret' })]
    }).releases
    expect(release?.name).toBe('Rotate GH_TOKEN=[redacted]')
  })

  it('keeps a page’s releases but never a cursor shaped like a credential', () => {
    const refused = page({ nodes: [node('v1.0.0')], next: 'GH_TOKEN=FICTIONAL_MARKER_123' })
    expect(refused.releases.map((each) => each.tag)).toEqual(['v1.0.0'])
    expect(refused.next).toEqual({ kind: 'stalled' })
    const listing = after(null, refused)
    expect(listing.cursor).toBeNull()
    expect(listing.history.end).toBe('stalled')
    expect(JSON.stringify(listing)).not.toContain('FICTIONAL_MARKER')
    expect(page({ next: 'Y3Vyc29yOnYyOpK5MjAyNi0xMi0wMQ==' }).next).toEqual({
      kind: 'cursor',
      cursor: 'Y3Vyc29yOnYyOpK5MjAyNi0xMi0wMQ=='
    })
  })

  it('counts a release without a draft flag or with an impossible date as not shown, never as none', () => {
    const { isDraft: _, ...unflagged } = node('v2.0.0', { databaseId: 2 })
    const read = page({
      nodes: [unflagged, node('v1.0.0', { databaseId: 1, publishedAt: '2026-02-30T01:00:00Z' })]
    })
    expect(read.releases).toEqual([])
    expect(read.unreadable).toBe(2)
  })

  it('refuses data GitHub answered with errors beside it, and a page longer than asked for', () => {
    expect(
      releasesPage(answer({ nodes: [node('v1.0.0')], errors: [{ message: 'partial' }] }), READ)
    ).toEqual({ refused: 'unknown-form' })
    const eleven = Array.from({ length: 11 }, (_, index) =>
      node(`v1.0.${index}`, { databaseId: index + 1 })
    )
    expect(releasesPage(answer({ nodes: eleven }), READ)).toEqual({ refused: 'unknown-form' })
  })

  it('reads paging that says there is more without a usable cursor as stalled', () => {
    expect(page({ nodes: [node('v1.0.0')], next: 'not a cursor!' }).next).toEqual({
      kind: 'stalled'
    })
  })

  it('refuses an answer for another account, repository or one now archived or unreadable', () => {
    expect(releasesPage(answer({ viewer: 'bob' }), READ)).toEqual({ refused: 'account' })
    expect(releasesPage(answer({ repository: null }), READ)).toEqual({ refused: 'inaccessible' })
    expect(releasesPage(answer({ repository: { nameWithOwner: 'ada/other' } }), READ)).toEqual({
      refused: 'moved'
    })
    expect(releasesPage(answer({}), { ...READ, repositoryId: 41 })).toEqual({ refused: 'moved' })
    expect(releasesPage(answer({ repository: { isArchived: true } }), READ)).toEqual({
      refused: 'archived'
    })
    expect(releasesPage('{"data":{}}', READ)).toEqual({ refused: 'unknown-form' })
  })
})

describe('listingAfter', () => {
  it('orders releases by when they were published, not created, once each', () => {
    const first = after(
      null,
      page({
        nodes: [at('v1.1.0', 11, '2026-11-01T00:00:00Z'), at('v2.0.0', 20, '2026-12-01T00:00:00Z')],
        next: 'Y3Vyc29yOjI='
      })
    )
    const second = after(
      first,
      page({
        nodes: [at('v2.0.0', 20, '2026-12-01T00:00:00Z'), at('v1.2.0', 12, '2026-12-01T00:00:00Z')],
        next: 'Y3Vyc29yOjQ='
      })
    )
    expect(second.history.releases.map((each) => each.tag)).toEqual(['v2.0.0', 'v1.2.0', 'v1.1.0'])
    expect(second.history.pagesRead).toBe(2)
    // v2.0.0 came again: GitHub's list moved between pages, so the listing doesn't claim all.
    expect(second.history.repeated).toBe(true)
    expect(second.history.end).toBeNull()
    expect(second.cursor).toBe('Y3Vyc29yOjQ=')
  })

  it('goes on past a page with no release shown', () => {
    const listing = after(
      null,
      page({ nodes: [node('v1.0.0', { isDraft: true })], next: 'Y3Vyc29yOjI=' })
    )
    expect(listing.history).toEqual({
      releases: [],
      pagesRead: 1,
      end: null,
      unreadable: 0,
      repeated: false
    })
    expect(listing.cursor).toBe('Y3Vyc29yOjI=')
  })

  it('ends when GitHub gives the same cursor again, keeping no cursor', () => {
    const first = after(null, page({ next: 'Y3Vyc29yOjI=' }))
    const again = after(first, page({ next: 'Y3Vyc29yOjI=' }))
    expect(again.history.end).toBe('stalled')
    expect(again.cursor).toBeNull()
  })

  it('ends on any cursor GitHub gave before, not only the last one', () => {
    const first = after(null, page({ next: 'QUFB' }))
    const second = after(first, page({ next: 'QkJC' }))
    const third = after(second, page({ nodes: [node('v1.0.0')], next: 'QUFB' }))
    expect(third.history.end).toBe('stalled')
    expect(third.cursor).toBeNull()
    expect(third.history.releases.map((each) => each.tag)).toEqual(['v1.0.0'])
  })

  it('refuses a release listed before that comes back otherwise: a draft, a prerelease or another tag', () => {
    const first = after(null, page({ nodes: [node('v1.0.0', { databaseId: 8 })], next: 'QUFB' }))
    for (const changes of [
      { isDraft: true },
      { isPrerelease: true },
      { tagName: 'v1.0.1' },
      { publishedAt: null }
    ])
      expect(
        listingAfter(first, page({ nodes: [node('v1.0.0', { databaseId: 8, ...changes })] }))
      ).toBe('changed')
    expect(
      listingAfter(
        null,
        page({
          nodes: [
            node('v1.0.0', { databaseId: 8 }),
            node('v1.0.0', { databaseId: 8, isDraft: true })
          ]
        })
      )
    ).toBe('changed')
  })

  it('stops at the page limit, and says when everything was listed', () => {
    let listing = after(null, page({ next: 'Y3Vyc29yOjE=' }))
    for (const cursor of ['Y3Vyc29yOjI=', 'Y3Vyc29yOjM=', 'Y3Vyc29yOjQ=', 'Y3Vyc29yOjU='])
      listing = after(listing, page({ next: cursor }))
    expect(listing.history.pagesRead).toBe(5)
    expect(listing.history.end).toBe('page-limit')
    expect(listing.cursor).toBeNull()
    expect(after(null, page({})).history.end).toBe('all-read')
  })
})

describe('releaseNotes', () => {
  const NOTES_READ = { ...READ, repositoryId: 42 }
  const LISTED: PublishedRelease = {
    id: 100,
    tag: 'v1.0.0',
    name: 'Release v1.0.0',
    publishedAt: '2026-12-01T10:00:00.000Z',
    url: 'https://github.com/ada/tool/releases/tag/v1.0.0',
    prerelease: false
  }
  const notes = (release: Record<string, unknown> | null, repository = {}) =>
    releaseNotes(answer({ repository: { release, ...repository } }), NOTES_READ, LISTED)

  it('gives the listed release’s notes with credentials and link query strings taken out', () => {
    expect(
      notes(
        node('v1.0.0', {
          description:
            'Fixed. password: hunter2 [build](https://example.com/a.zip?X-Amz-Signature=abc)'
        })
      )
    ).toEqual({
      notes: 'Fixed. password: [redacted] [build](https://example.com/a.zip)',
      truncated: false
    })
  })

  it('takes the query out of signed links whatever their path, host or parameters, keeping Markdown whole', () => {
    expect(notes(node('v1.0.0', { description: SIGNED_LINKS.join('\n') }))).toEqual({
      notes:
        '[file](https://example.invalid/Build_(Linux).zip)\n[file](https://[::1]/path)\n[file](//example.invalid/path)\n[file](//example.invalid/path)',
      truncated: false
    })
  })

  it('redacts before cutting long notes, and says they were cut', () => {
    const read = notes(node('v1.0.0', { description: `GH_TOKEN=${'s'.repeat(30_000)}` }))
    expect(read).toEqual({ notes: 'GH_TOKEN=[redacted]', truncated: false })
    const long = notes(node('v1.0.0', { description: 'a'.repeat(20_001) }))
    expect(long).toMatchObject({ truncated: true })
    expect('notes' in long && long.notes.length).toBe(20_000)
  })

  it('refuses a release that is no longer the one listed', () => {
    expect(notes(null)).toEqual({ refused: 'changed' })
    expect(notes(node('v1.0.0', { databaseId: 101 }))).toEqual({ refused: 'changed' })
    expect(notes(node('v1.0.0', { isDraft: true }))).toEqual({ refused: 'changed' })
    expect(notes(node('v1.0.0', { isPrerelease: true }))).toEqual({ refused: 'changed' })
    expect(notes(node('v1.0.0', { publishedAt: '2026-12-02T10:00:00Z' }))).toEqual({
      refused: 'changed'
    })
  })

  it('refuses notes of a repository archived or replaced since it was listed', () => {
    expect(notes(node('v1.0.0'), { isArchived: true })).toEqual({ refused: 'archived' })
    expect(notes(node('v1.0.0'), { databaseId: 43 })).toEqual({ refused: 'moved' })
  })
})
